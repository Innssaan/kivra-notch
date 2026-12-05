//! Voice command actions. The user chose immediate execution (no confirmation step), so the
//! safety lives here instead: system processes are never closed, apps are asked to close politely
//! first, and an app showing a window after that (e.g. "save changes?") is left alone.

use serde::Serialize;
use serde_json::Value;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct VoiceResult {
    /// The action Gemini picked: open_app | close_app | media | volume | focus | search | ask | unknown
    pub action: String,
    /// "ok" | "not_found" | "protected" | "kept_open" | "failed"
    pub status: &'static str,
    /// App name, media verb, search text…
    pub target: String,
    pub number: Option<f64>,
    pub transcript: String,
    /// Extra fields for KIVRA's own menus (handled by the Island UI).
    pub on: Option<bool>,
    pub text: String,
    pub time: String,
    pub day: String,
    pub language: String,
}

/// Lowercase letters and digits only, so "Discord", "discord.exe" and "Dis-cord" compare equal.
pub fn norm(s: &str) -> String {
    s.to_lowercase().trim_end_matches(".exe").chars().filter(|c| c.is_alphanumeric()).collect()
}

/// Best match for `query` among `names`: exact, then prefix, then contained (shortest wins).
pub fn best_match<'a>(query: &str, names: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    let q = norm(query);
    if q.len() < 2 {
        return None;
    }
    let mut best: Option<(u8, usize, &str)> = None;
    for n in names {
        let k = norm(n);
        let rank = if k == q {
            0
        } else if k.starts_with(&q) {
            1
        } else if k.contains(&q) {
            2
        } else {
            continue;
        };
        if best.is_none_or(|(r, len, _)| (rank, k.len()) < (r, len)) {
            best = Some((rank, k.len(), n));
        }
    }
    best.map(|(_, _, n)| n)
}

/// Processes voice can never close.
const PROTECTED: &[&str] = &[
    "system", "registry", "smss", "csrss", "wininit", "winlogon", "services", "lsass", "svchost", "dwm", "explorer",
    "fontdrvhost", "sihost", "taskhostw", "ctfmon", "searchhost", "startmenuexperiencehost", "shellexperiencehost",
    "runtimebroker", "securityhealthservice", "msmpeng", "audiodg", "conhost", "kivra", "lockapp", "textinputhost",
];

pub fn is_protected(process: &str) -> bool {
    PROTECTED.contains(&norm(process).as_str())
}

// ---------- open ----------

static START_APPS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// Start-menu apps (name, AppUserModelID) as Windows lists them, cached after the first call.
pub fn start_apps() -> Vec<(String, String)> {
    let mut cache = START_APPS.lock().unwrap();
    if cache.is_empty() {
        use std::os::windows::process::CommandExt;
        let out = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output();
        if let Ok(o) = out {
            let v: Value = serde_json::from_slice(&o.stdout).unwrap_or(Value::Null);
            let items = if v.is_array() { v.as_array().cloned().unwrap_or_default() } else { vec![v] };
            *cache = items
                .iter()
                .filter_map(|x| Some((x["Name"].as_str()?.to_string(), x["AppID"].as_str()?.to_string())))
                .collect();
        }
    }
    cache.clone()
}

fn open_app(name: &str) -> (&'static str, String) {
    let apps = start_apps();
    let Some(found) = best_match(name, apps.iter().map(|(n, _)| n.as_str())) else {
        return ("not_found", name.to_string());
    };
    let id = &apps.iter().find(|(n, _)| n == found).unwrap().1;
    let ok = std::process::Command::new("explorer.exe").arg(format!("shell:AppsFolder\\{id}")).spawn().is_ok();
    (if ok { "ok" } else { "failed" }, found.to_string())
}

#[derive(serde::Serialize)]
pub struct App {
    name: String,
    id: String,
}

/// Start-menu apps for the launcher page (links to websites are left out).
#[tauri::command]
pub async fn apps_list() -> Vec<App> {
    let mut v: Vec<App> = start_apps()
        .into_iter()
        .filter(|(_, id)| !id.starts_with("http"))
        .map(|(name, id)| App { name, id })
        .collect();
    v.sort_by_key(|a| a.name.to_lowercase());
    v
}

/// Launches an app by its AppUserModelID, only if Windows listed it (no arbitrary commands).
#[tauri::command]
pub async fn app_launch(id: String) -> Result<(), String> {
    if !start_apps().iter().any(|(_, x)| *x == id) {
        return Err("unknown app".into());
    }
    std::process::Command::new("explorer.exe").arg(format!("shell:AppsFolder\\{id}")).spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ---------- close ----------

#[cfg(windows)]
fn visible_windows(pids: &[u32]) -> Vec<(windows::Win32::Foundation::HWND, u32)> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible};
    struct Ctx<'a> {
        pids: &'a [u32],
        out: Vec<(HWND, u32)>,
    }
    unsafe extern "system" fn cb(h: HWND, l: LPARAM) -> BOOL {
        let ctx = &mut *(l.0 as *mut Ctx);
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid));
        if ctx.pids.contains(&pid) && IsWindowVisible(h).as_bool() {
            ctx.out.push((h, pid));
        }
        BOOL(1)
    }
    let mut ctx = Ctx { pids, out: Vec::new() };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.out
}

fn close_app(name: &str) -> (&'static str, String) {
    use sysinfo::{Pid, ProcessesToUpdate, System};
    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let names: Vec<String> = sys.processes().values().map(|p| p.name().to_string_lossy().to_string()).collect();
    let Some(found) = best_match(name, names.iter().map(String::as_str)).map(str::to_string) else {
        return ("not_found", name.to_string());
    };
    let display = found.trim_end_matches(".exe").trim_end_matches(".EXE").to_string();
    if is_protected(&found) {
        return ("protected", display);
    }
    let me = std::process::id();
    let pids: Vec<u32> = sys
        .processes()
        .iter()
        .filter(|(pid, p)| p.name().to_string_lossy() == found && pid.as_u32() != me)
        .map(|(pid, _)| pid.as_u32())
        .collect();

    // 1) Ask politely: WM_CLOSE to every visible window, like clicking ✕.
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
        for (h, _) in visible_windows(&pids) {
            let _ = PostMessageW(Some(h), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
    }
    std::thread::sleep(Duration::from_millis(2500));

    // 2) Still running with no visible window = it went to the tray (Discord, Steam…): end it.
    //    Still showing a window = probably asking to save: leave it to the user.
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let alive: Vec<u32> = pids.iter().copied().filter(|p| sys.process(Pid::from_u32(*p)).is_some()).collect();
    if alive.is_empty() {
        return ("ok", display);
    }
    #[cfg(windows)]
    if !visible_windows(&alive).is_empty() {
        return ("kept_open", display);
    }
    for p in alive {
        if let Some(proc_) = sys.process(Pid::from_u32(p)) {
            proc_.kill();
        }
    }
    ("ok", display)
}

// ---------- dispatch ----------

fn url_encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

pub fn execute(app: &AppHandle, cmd: &Value) -> VoiceResult {
    let action = cmd["action"].as_str().unwrap_or("unknown").to_string();
    let target = cmd["target"].as_str().unwrap_or("").trim().to_string();
    let number = cmd["number"].as_f64();
    let transcript = cmd["transcript"].as_str().unwrap_or("").to_string();
    let field = |k: &str| cmd[k].as_str().unwrap_or("").trim().to_string();
    let mut res = VoiceResult {
        action: action.clone(),
        status: "ok",
        target: target.clone(),
        number,
        transcript,
        on: cmd["on"].as_bool(),
        text: field("text"),
        time: field("time"),
        day: field("day"),
        language: field("language"),
    };

    match action.as_str() {
        "open_app" => (res.status, res.target) = open_app(&target),
        "close_app" => (res.status, res.target) = close_app(&target),
        "media" => {
            let verb = match target.as_str() {
                "next" => "next",
                "previous" | "prev" => "prev",
                _ => "toggle",
            };
            res.status = if crate::media::act(verb).unwrap_or(false) { "ok" } else { "failed" };
        }
        "volume" => {
            let ok = match (target.as_str(), number) {
                ("mute", _) => crate::audio::set_mute(true),
                ("unmute", _) => crate::audio::set_mute(false),
                ("up", _) => crate::audio::nudge(0.1),
                ("down", _) => crate::audio::nudge(-0.1),
                (_, Some(n)) => crate::audio::set_level((n / 100.0) as f32),
                _ => Err(()),
            };
            res.status = if ok.is_ok() { "ok" } else { "failed" };
            res.number = crate::audio::level().map(|l| (l * 100.0).round() as f64);
        }
        "search" => {
            let q = if target.is_empty() { res.transcript.clone() } else { target.clone() };
            let url = format!("https://www.google.com/search?q={}", url_encode(&q));
            res.status = if std::process::Command::new("explorer.exe").arg(url).spawn().is_ok() { "ok" } else { "failed" };
        }
        "screenshot" => res.status = if crate::clip::screenshot().is_ok() { "ok" } else { "failed" },
        // Handled by the Island UI: KIVRA's own menus, focus timer, tasks, AI and translation.
        "focus" | "ask" | "open_page" | "setting" | "add_task" | "calculate" | "translate" | "stop_focus" => {
            let _ = app.emit("voice-command", &res);
        }
        _ => res.status = "failed",
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matching() {
        let names = ["Discord", "Discover Help", "Steam", "Spotify", "Visual Studio Code"];
        assert_eq!(best_match("discord", names.iter().copied()), Some("Discord"));
        assert_eq!(best_match("Disc", names.iter().copied()), Some("Discord")); // shortest prefix
        assert_eq!(best_match("studio code", names.iter().copied()), Some("Visual Studio Code"));
        assert_eq!(best_match("x", names.iter().copied()), None);
        assert_eq!(best_match("photoshop", names.iter().copied()), None);
    }

    #[test]
    fn protection_and_encoding() {
        assert!(is_protected("explorer.exe"));
        assert!(is_protected("svchost.exe"));
        assert!(is_protected("KIVRA.exe"));
        assert!(!is_protected("Discord.exe"));
        assert_eq!(url_encode("cuaca bandung"), "cuaca%20bandung");
    }
}
