//! Local SQLite store (PRD §8): settings, tasks, focus history. Versioned migrations via user_version.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct Db(pub Mutex<Connection>);

/// Append only: never edit a shipped migration, add a new one.
const MIGRATIONS: &[&str] = &[
    // v1
    "CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     CREATE TABLE tasks (
       id TEXT PRIMARY KEY,
       title TEXT NOT NULL,
       date TEXT NOT NULL,
       start_time TEXT NOT NULL DEFAULT '',
       end_time TEXT NOT NULL DEFAULT '',
       done INTEGER NOT NULL DEFAULT 0,
       created_at INTEGER NOT NULL
     );
     CREATE INDEX tasks_date ON tasks(date);
     CREATE TABLE focus_sessions (
       id INTEGER PRIMARY KEY,
       started_at INTEGER NOT NULL,
       ended_at INTEGER NOT NULL,
       planned_ms INTEGER NOT NULL,
       completed INTEGER NOT NULL
     );",
];

pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let version: usize = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

pub fn open(app: &AppHandle) -> Result<Connection, Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let mut conn = Connection::open(dir.join("kivra.db"))?;
    // WAL survives interrupted writes (PRD §8 "safe recovery").
    conn.pragma_update(None, "journal_mode", "WAL")?;
    migrate(&mut conn)?;
    Ok(conn)
}

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

#[tauri::command]
pub fn kv_get(db: State<Db>, key: String) -> Result<Option<String>, String> {
    db.0.lock()
        .unwrap()
        .query_row("SELECT value FROM app_settings WHERE key = ?1", [&key], |r| r.get(0))
        .optional()
        .map_err(err)
}

/// `value: None` deletes the key. Every window is told so settings stay in sync.
#[tauri::command]
pub fn kv_set(app: AppHandle, db: State<Db>, key: String, value: Option<String>) -> Result<(), String> {
    {
        let conn = db.0.lock().unwrap();
        match &value {
            Some(v) => conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, v],
            ),
            None => conn.execute("DELETE FROM app_settings WHERE key = ?1", [&key]),
        }
        .map_err(err)?;
    }
    let _ = app.emit("kv-changed", (&key, &value));
    if key == "settings" {
        // async: creating windows from a sync command deadlocks on Windows.
        let app = app.clone();
        tauri::async_runtime::spawn(async move { crate::islands::sync(&app) });
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Task {
    id: String,
    title: String,
    date: String,
    start: String,
    end: String,
    done: bool,
}

pub fn all_tasks(conn: &Connection) -> rusqlite::Result<Vec<Task>> {
    let mut st = conn.prepare("SELECT id, title, date, start_time, end_time, done FROM tasks ORDER BY date, start_time, created_at")?;
    let rows = st.query_map([], |r| {
        Ok(Task { id: r.get(0)?, title: r.get(1)?, date: r.get(2)?, start: r.get(3)?, end: r.get(4)?, done: r.get(5)? })
    })?;
    rows.collect()
}

pub fn save_task(conn: &Connection, t: &Task, now_ms: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO tasks (id, title, date, start_time, end_time, done, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, date = excluded.date,
           start_time = excluded.start_time, end_time = excluded.end_time, done = excluded.done",
        params![t.id, t.title, t.date, t.start, t.end, t.done, now_ms],
    )?;
    Ok(())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[tauri::command]
pub fn tasks_all(db: State<Db>) -> Result<Vec<Task>, String> {
    all_tasks(&db.0.lock().unwrap()).map_err(err)
}

#[tauri::command]
pub fn task_save(app: AppHandle, db: State<Db>, task: Task) -> Result<(), String> {
    if task.title.trim().is_empty() || task.title.len() > 500 {
        return Err("invalid title".into());
    }
    save_task(&db.0.lock().unwrap(), &task, now_ms()).map_err(err)?;
    let _ = app.emit("tasks-changed", ());
    Ok(())
}

#[tauri::command]
pub fn task_delete(app: AppHandle, db: State<Db>, id: String) -> Result<(), String> {
    db.0.lock().unwrap().execute("DELETE FROM tasks WHERE id = ?1", [&id]).map_err(err)?;
    let _ = app.emit("tasks-changed", ());
    Ok(())
}

/// Ends the active focus session and logs it. Returns false if another Island already ended it,
/// so a session is recorded once even with one Island per monitor.
pub fn finish_focus(conn: &Connection, completed: bool, now: i64) -> rusqlite::Result<bool> {
    let raw: Option<String> = conn
        .query_row("SELECT value FROM app_settings WHERE key = 'focus.active'", [], |r| r.get(0))
        .optional()?;
    let Some(raw) = raw else { return Ok(false) };
    conn.execute("DELETE FROM app_settings WHERE key = 'focus.active'", [])?;
    let v: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    let (start, end, total) = (v["start"].as_i64(), v["end"].as_i64(), v["total"].as_i64());
    if let (Some(start), Some(end), Some(total)) = (start, end, total) {
        conn.execute(
            "INSERT INTO focus_sessions (started_at, ended_at, planned_ms, completed) VALUES (?1, ?2, ?3, ?4)",
            params![start, now.min(end), total, completed],
        )?;
    }
    Ok(true)
}

#[tauri::command]
pub fn focus_finish(app: AppHandle, db: State<Db>, completed: bool) -> Result<bool, String> {
    let done = finish_focus(&db.0.lock().unwrap(), completed, now_ms()).map_err(err)?;
    if done {
        let _ = app.emit("kv-changed", ("focus.active", None::<String>));
    }
    Ok(done)
}

#[derive(Serialize, Debug, PartialEq)]
pub struct DayMinutes {
    date: String,
    minutes: i64,
}

/// Completed focus minutes per local day for the last `days` days (days without focus omitted).
pub fn focus_days(conn: &Connection, days: i64) -> rusqlite::Result<Vec<DayMinutes>> {
    let mut st = conn.prepare(
        "SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS d,
                SUM(ended_at - started_at) / 60000
         FROM focus_sessions
         WHERE completed = 1 AND started_at >= ?1
         GROUP BY d ORDER BY d",
    )?;
    // A rolling window one day wider than asked; the UI picks the exact local days it shows.
    let since = now_ms() - (days + 1) * 86_400_000;
    let rows = st.query_map([since], |r| Ok(DayMinutes { date: r.get(0)?, minutes: r.get(1)? }))?;
    rows.collect()
}

#[tauri::command]
pub fn focus_stats(db: State<Db>, days: i64) -> Result<Vec<DayMinutes>, String> {
    focus_days(&db.0.lock().unwrap(), days.clamp(1, 60)).map_err(err)
}

/// Writes tasks, focus history and settings (never the API key) to Documents\KIVRA as JSON,
/// plus the tasks as Markdown. Returns the folder; the UI opens it in Explorer.
#[tauri::command]
pub fn export_data(app: AppHandle, db: State<Db>) -> Result<String, String> {
    let conn = db.0.lock().unwrap();
    let tasks = all_tasks(&conn).map_err(err)?;
    let mut st = conn.prepare("SELECT started_at, ended_at, planned_ms, completed FROM focus_sessions ORDER BY started_at").map_err(err)?;
    let focus: Vec<serde_json::Value> = st
        .query_map([], |r| {
            Ok(serde_json::json!({ "startedAt": r.get::<_, i64>(0)?, "endedAt": r.get::<_, i64>(1)?, "plannedMs": r.get::<_, i64>(2)?, "completed": r.get::<_, bool>(3)? }))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(err)?;
    let settings: Option<String> = conn.query_row("SELECT value FROM app_settings WHERE key = 'settings'", [], |r| r.get(0)).optional().map_err(err)?;
    drop(st);
    drop(conn);

    let dir = app.path().document_dir().map_err(|e| e.to_string())?.join("KIVRA");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = chrono_like_stamp();
    let json = serde_json::json!({
        "app": "KIVRA",
        "exportedAt": stamp,
        "tasks": tasks,
        "focusSessions": focus,
        "settings": settings.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
    });
    std::fs::write(dir.join(format!("kivra-export-{stamp}.json")), serde_json::to_string_pretty(&json).unwrap()).map_err(|e| e.to_string())?;
    let mut md = String::from("# KIVRA tasks\n");
    let mut last_date = String::new();
    for t in &tasks {
        if t.date != last_date {
            md.push_str(&format!("\n## {}\n\n", t.date));
            last_date = t.date.clone();
        }
        let when = if t.start.is_empty() { String::new() } else if t.end.is_empty() { format!(" ({})", t.start) } else { format!(" ({}–{})", t.start, t.end) };
        md.push_str(&format!("- [{}] {}{}\n", if t.done { "x" } else { " " }, t.title, when));
    }
    std::fs::write(dir.join(format!("kivra-tasks-{stamp}.md")), md).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// Local timestamp for file names, e.g. 20261203-0115.
fn chrono_like_stamp() -> String {
    #[cfg(windows)]
    {
        let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
        return format!("{:04}{:02}{:02}-{:02}{:02}", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute);
    }
    #[allow(unreachable_code)]
    now_ms().to_string()
}

/// "Delete all local data" (PRD §8.1). The API key is removed separately via secret_delete.
#[tauri::command]
pub fn data_clear(app: AppHandle, db: State<Db>) -> Result<(), String> {
    db.0.lock()
        .unwrap()
        .execute_batch("BEGIN; DELETE FROM tasks; DELETE FROM focus_sessions; DELETE FROM app_settings; COMMIT;")
        .map_err(err)?;
    let _ = app.emit("kv-changed", ("settings", None::<String>));
    let _ = app.emit("data-cleared", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_idempotently_and_round_trips_tasks() {
        let mut c = Connection::open_in_memory().unwrap();
        migrate(&mut c).unwrap();
        migrate(&mut c).unwrap(); // second run is a no-op
        let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);

        let mut t = Task { id: "a".into(), title: "Plan".into(), date: "2026-12-02".into(), start: "09:00".into(), end: "".into(), done: false };
        save_task(&c, &t, 1).unwrap();
        t.done = true;
        save_task(&c, &t, 2).unwrap(); // upsert, not duplicate
        assert_eq!(all_tasks(&c).unwrap(), vec![t]);
    }

    #[test]
    fn focus_minutes_per_day() {
        let mut c = Connection::open_in_memory().unwrap();
        migrate(&mut c).unwrap();
        let now = now_ms();
        c.execute("INSERT INTO focus_sessions (started_at, ended_at, planned_ms, completed) VALUES (?1, ?2, 0, 1)", params![now - 30 * 60000, now]).unwrap();
        c.execute("INSERT INTO focus_sessions (started_at, ended_at, planned_ms, completed) VALUES (?1, ?2, 0, 0)", params![now - 10 * 60000, now]).unwrap();
        let days = focus_days(&c, 7).unwrap();
        assert_eq!(days.len(), 1);
        assert_eq!(days[0].minutes, 30); // the unfinished session does not count
    }

    #[test]
    fn focus_is_finished_once() {
        let mut c = Connection::open_in_memory().unwrap();
        migrate(&mut c).unwrap();
        c.execute("INSERT INTO app_settings VALUES ('focus.active', '{\"start\":0,\"end\":1500,\"total\":1500}')", []).unwrap();
        assert!(finish_focus(&c, true, 2000).unwrap());
        assert!(!finish_focus(&c, true, 2000).unwrap()); // second Island: nothing left to finish
        let n: i64 = c.query_row("SELECT COUNT(*) FROM focus_sessions WHERE ended_at = 1500", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
    }
}
