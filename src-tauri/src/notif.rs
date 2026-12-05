//! Notifications from other apps (PRD §5.8). Windows only lets packaged (MSIX) apps use the official
//! listener API, so KIVRA reads the user's own notification database read-only instead:
//! %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db. Nothing is written there, the
//! history stays in memory, and if Windows changes the format KIVRA just stops showing them.

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

/// Settings → "App notifications on the notch".
pub static ENABLED: AtomicBool = AtomicBool::new(true);
const KEEP: usize = 30;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppNotification {
    pub id: i64,
    pub app_id: String,
    pub app: String,
    pub title: String,
    pub body: String,
    /// Unix ms.
    pub at: i64,
}

pub struct Recent(pub Mutex<VecDeque<AppNotification>>);

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|e| *e < 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if ent.starts_with("#x") => u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32),
            _ if ent.starts_with('#') => ent[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The visible text lines of a toast payload: `<text>` elements in order.
pub fn toast_texts(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(i) = rest.find("<text") {
        rest = &rest[i + 5..];
        // `<text>` or `<text attr="…">`, but not `<textBox>` etc.
        if !rest.starts_with('>') && !rest.starts_with(' ') && !rest.starts_with('/') {
            continue;
        }
        if rest.starts_with('/') || rest.find('>').is_some_and(|g| rest[..g].ends_with('/')) {
            continue; // empty element
        }
        let Some(open_end) = rest.find('>') else { break };
        rest = &rest[open_end + 1..];
        let Some(close) = rest.find("</text>") else { break };
        let t = unescape(rest[..close].trim());
        if !t.is_empty() {
            out.push(t);
        }
        rest = &rest[close + 7..];
    }
    out
}

/// Readable app name: the Start-menu name when Windows lists the app, else a cleaned-up id.
fn app_name(app_id: &str) -> String {
    if let Some((name, _)) = crate::actions::start_apps().into_iter().find(|(_, id)| id.eq_ignore_ascii_case(app_id)) {
        return name;
    }
    fallback_name(app_id)
}

/// Name from the id alone, for apps the Start menu does not list.
fn fallback_name(app_id: &str) -> String {
    // A program path ("{GUID}\WindowsPowerShell\v1.0\powershell.exe") -> its file name: "Powershell".
    if app_id.contains('\\') || app_id.contains('/') {
        let file = app_id.rsplit(['\\', '/']).next().unwrap_or(app_id);
        let stem = file.rsplit_once('.').map_or(file, |(s, _)| s);
        let mut c = stem.chars();
        return c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_else(|| stem.to_string());
    }
    // "Microsoft.ScreenSketch_8wekyb3d8bbwe!App" -> "ScreenSketch"; "Chrome" -> "Chrome"
    let base = app_id.split('!').next().unwrap_or(app_id).split('_').next().unwrap_or(app_id);
    base.rsplit('.').next().unwrap_or(base).to_string()
}

fn filetime_to_unix_ms(ft: i64) -> i64 {
    (ft - 116_444_736_000_000_000) / 10_000
}

fn open() -> Option<Connection> {
    let base = std::env::var("LOCALAPPDATA").ok()?;
    let path = std::path::Path::new(&base).join(r"Microsoft\Windows\Notifications\wpndatabase.db");
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()
}

/// Watches for new toasts and emits `app-notification` for each.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut conn: Option<Connection> = None;
        let mut last_id: Option<i64> = None;
        loop {
            std::thread::sleep(Duration::from_millis(1500));
            if !ENABLED.load(Ordering::Relaxed) {
                last_id = None; // when switched back on, don't replay what arrived meanwhile
                continue;
            }
            if conn.is_none() {
                conn = open();
            }
            let Some(c) = conn.as_ref() else { continue };
            let max: Option<i64> = c.query_row("SELECT MAX(Id) FROM Notification", [], |r| r.get(0)).ok().flatten();
            let Some(max) = max else { continue };
            let Some(from) = last_id else {
                last_id = Some(max); // start from "now": old notifications are not shown again
                continue;
            };
            if max <= from {
                continue;
            }
            let fetched: Option<Vec<(i64, String, Vec<u8>, i64)>> = c
                .prepare(
                    "SELECT n.Id, h.PrimaryId, n.Payload, n.ArrivalTime FROM Notification n
                     JOIN NotificationHandler h ON h.RecordId = n.HandlerId
                     WHERE n.Type = 'toast' AND n.Id > ?1 ORDER BY n.Id",
                )
                .ok()
                .map(|mut st| {
                    st.query_map([from], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Vec<u8>>(2)?, r.get(3)?)))
                        .map(|it| it.filter_map(Result::ok).collect())
                        .unwrap_or_default()
                });
            let Some(rows) = fetched else {
                conn = None; // database replaced or locked oddly: reopen next round
                continue;
            };
            last_id = Some(max);
            for (id, app_id, payload, arrival) in rows {
                let texts = toast_texts(&String::from_utf8_lossy(&payload));
                let Some(title) = texts.first().cloned() else { continue };
                let n = AppNotification {
                    id,
                    app: app_name(&app_id),
                    app_id,
                    title,
                    body: texts[1..].join(" · "),
                    at: filetime_to_unix_ms(arrival),
                };
                {
                    let st = app.state::<Recent>();
                    let mut list = st.0.lock().unwrap();
                    list.push_front(n.clone());
                    list.truncate(KEEP);
                }
                let _ = app.emit("app-notification", &n);
            }
        }
    });
}

#[tauri::command]
pub fn notif_recent(st: tauri::State<Recent>) -> Vec<AppNotification> {
    st.0.lock().unwrap().iter().cloned().collect()
}

#[tauri::command]
pub fn notif_clear(app: AppHandle, st: tauri::State<Recent>) {
    st.0.lock().unwrap().clear();
    let _ = app.emit("app-notification-cleared", ());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_toast_text() {
        let xml = r#"<toast launch="x"><visual><binding template="ToastGeneric"><text hint-maxLines="1">Rina</text><text>Meeting moved to 3 PM &amp; see you</text><text/><image src="a.png"/></binding></visual></toast>"#;
        assert_eq!(toast_texts(xml), vec!["Rina".to_string(), "Meeting moved to 3 PM & see you".to_string()]);
        assert_eq!(unescape("a &lt;b&gt; &#65;&#x42; &unknown;"), "a <b> AB &unknown;");
        assert_eq!(filetime_to_unix_ms(116_444_736_000_000_000), 0);
    }

    #[test]
    fn app_names_without_start_menu_entry() {
        assert_eq!(fallback_name(r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"), "Powershell");
        assert_eq!(fallback_name("Microsoft.ScreenSketch_8wekyb3d8bbwe!App"), "ScreenSketch");
        assert_eq!(fallback_name("Chrome"), "Chrome");
    }
}
