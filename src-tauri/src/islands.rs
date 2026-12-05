//! One Island window per chosen monitor ("primary", "all", or a monitor name from Settings),
//! plus the cursor watcher that makes each window click-through outside its notch.

use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, Monitor, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window};

use crate::{db, fullscreen};

/// Settings → "Hide during fullscreen apps and games". Cached here so the watcher never touches the DB.
static HIDE_FULLSCREEN: AtomicBool = AtomicBool::new(false);

pub const PREFIX: &str = "island-";
// Must match DEFAULTS in src/settings.ts.
const DEFAULT_TOGGLE: &str = "ctrl+alt+k";
const DEFAULT_ASK: &str = "ctrl+alt+a";
const DEFAULT_VOICE: &str = "ctrl+alt+v";

/// True when Windows' display language is Indonesian (used for "auto").
#[cfg(windows)]
fn system_is_indonesian() -> bool {
    use windows::Win32::Globalization::GetUserDefaultLocaleName;
    let mut buf = [0u16; 85];
    let n = unsafe { GetUserDefaultLocaleName(&mut buf) } as usize;
    n > 1 && String::from_utf16_lossy(&buf[..n - 1]).to_lowercase().starts_with("id")
}
#[cfg(not(windows))]
fn system_is_indonesian() -> bool {
    false
}

fn set_tray_language(app: &AppHandle, pref: &str) {
    let id = pref == "id" || (pref == "auto" && system_is_indonesian());
    let labels = if id {
        ["Tampilkan / Sembunyikan Island", "Pengaturan…", "Keluar dari KIVRA"]
    } else {
        ["Show / Hide Island", "Settings…", "Quit KIVRA"]
    };
    if let Some(items) = app.try_state::<crate::TrayItems>() {
        for (item, text) in items.0.iter().zip(labels) {
            let _ = item.set_text(text);
        }
    }
}
const TOP_OFFSET: f64 = 0.0; // must match TOP_OFFSET in src/logic.ts (notch sits flush with the top edge)
const WINDOW: (f64, f64) = (780.0, 290.0); // initial logical size; the UI resizes it for the notch scale

/// Logical (already scaled) size of the visible notch, per Island window label.
pub struct Hits(pub Mutex<HashMap<String, (f64, f64)>>);

#[tauri::command]
pub fn set_hit(window: Window, hits: tauri::State<Hits>, w: f64, h: f64) {
    hits.0.lock().unwrap().insert(window.label().to_string(), (w, h));
}

fn label_for(m: &Monitor) -> String {
    let name = m.name().map(|n| n.as_str()).unwrap_or("default");
    format!("{PREFIX}{}", name.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>())
}

/// Percent-encodes a monitor name for the page URL (names look like `\\.\DISPLAY1`).
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

pub fn islands(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows().into_iter().filter(|(l, _)| l.starts_with(PREFIX)).map(|(_, w)| w).collect()
}

/// One string setting, e.g. the AI model.
pub fn setting_str(app: &AppHandle, key: &str) -> Option<String> {
    settings(app)[key].as_str().map(String::from)
}

/// The saved settings object (empty when unset or unreadable).
fn settings(app: &AppHandle) -> serde_json::Value {
    let Some(db) = app.try_state::<db::Db>() else { return serde_json::Value::Null };
    let raw: Option<String> = db
        .0
        .lock()
        .unwrap()
        .query_row("SELECT value FROM app_settings WHERE key = 'settings'", [], |r| r.get(0))
        .ok();
    raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}

/// Settings → notch position: 0 center, 1 left, 2 right.
static ALIGN: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
/// Logical gap the stage keeps between the notch and the screen edge when aligned left/right (island.css).
const EDGE: f64 = 24.0;

fn align_of(s: &str) -> u8 {
    match s {
        "left" => 1,
        "right" => 2,
        _ => 0,
    }
}

/// Window x for a window `width` px wide on a monitor starting at `mx`, `mw` px wide.
fn window_x(align: u8, mx: i32, mw: i32, width: i32) -> i32 {
    match align {
        1 => mx,
        2 => mx + mw - width,
        _ => mx + (mw - width) / 2,
    }
}

/// Left edge of the notch inside a window at `px`, `win_w` wide, for a notch `notch_w` wide (all physical px).
fn notch_x(align: u8, px: f64, win_w: f64, notch_w: f64, scale: f64) -> f64 {
    match align {
        1 => px + EDGE * scale,
        2 => px + win_w - notch_w - EDGE * scale,
        _ => px + (win_w - notch_w) / 2.0,
    }
}

fn place(w: &WebviewWindow, m: &Monitor) {
    let width = w.outer_size().map(|s| s.width as i32).unwrap_or((WINDOW.0 * m.scale_factor()) as i32);
    let x = window_x(ALIGN.load(Ordering::Relaxed), m.position().x, m.size().width as i32, width);
    let _ = w.set_position(PhysicalPosition::new(x, m.position().y));
}

/// Creates, moves and closes Island windows so there is exactly one per chosen monitor.
pub fn sync(app: &AppHandle) {
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten().or_else(|| monitors.first().cloned());
    let s = settings(app);
    ALIGN.store(align_of(s["notchAlign"].as_str().unwrap_or("center")), Ordering::Relaxed);
    crate::autostart::apply(s["autostart"].as_bool().unwrap_or(true));
    HIDE_FULLSCREEN.store(s["hideFullscreen"].as_bool().unwrap_or(false), Ordering::Relaxed);
    crate::clip::set_enabled(app, s["clipboardHistory"].as_bool().unwrap_or(true));
    crate::notif::ENABLED.store(s["appNotifications"].as_bool().unwrap_or(true), Ordering::Relaxed);
    crate::shortcuts::apply(
        app,
        s["shortcutToggle"].as_str().unwrap_or(DEFAULT_TOGGLE),
        s["shortcutAsk"].as_str().unwrap_or(DEFAULT_ASK),
        s["shortcutVoice"].as_str().unwrap_or(DEFAULT_VOICE),
    );
    set_tray_language(app, s["language"].as_str().unwrap_or("auto"));
    let pick = s["monitor"].as_str().unwrap_or("primary").to_string();
    let mut wanted: Vec<Monitor> = match pick.as_str() {
        "all" => monitors.clone(),
        "primary" => primary.clone().into_iter().collect(),
        name => monitors.iter().filter(|m| m.name().is_some_and(|n| n == name)).cloned().collect(),
    };
    if wanted.is_empty() {
        // The chosen monitor is unplugged: fall back to the primary rather than showing nothing.
        wanted = primary.into_iter().collect();
    }

    let keep: HashSet<String> = wanted.iter().map(label_for).collect();
    for m in &wanted {
        let label = label_for(m);
        if let Some(w) = app.get_webview_window(&label) {
            place(&w, m);
            continue;
        }
        let url = format!("index.html?monitor={}", encode(m.name().map(|n| n.as_str()).unwrap_or("")));
        // Built visible (transparent until React paints): a hidden-at-creation WebView2 throttles timers.
        let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .title("KIVRA")
            .inner_size(WINDOW.0, WINDOW.1)
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false)
            .build();
        if let Ok(w) = built {
            place(&w, m);
        }
    }
    for w in islands(app) {
        if !keep.contains(w.label()) {
            app.state::<Hits>().0.lock().unwrap().remove(w.label());
            let _ = w.destroy();
        }
    }
}

#[derive(Serialize, Clone)]
struct Hover<'a> {
    label: &'a str,
    inside: bool,
}

fn monitor_signature(app: &AppHandle) -> String {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| format!("{:?}{:?}{:?}", m.name(), m.position(), m.size()))
        .collect()
}

/// Watches the cursor for every Island: click-through outside the notch, `island-hover` events in and out.
/// The hit area extends up to the screen edge so flicking the cursor to the top also opens it.
/// Also re-syncs windows when monitors are plugged, unplugged or rearranged.
// shortcut: polls at 25 Hz; a low-level mouse hook would avoid polling if idle CPU becomes an issue
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mut inside: HashMap<String, bool> = HashMap::new();
        let mut auto_hidden: HashSet<String> = HashSet::new();
        let mut signature = monitor_signature(&app);
        let mut tick: u32 = 0;
        loop {
            std::thread::sleep(Duration::from_millis(40));
            tick = tick.wrapping_add(1);
            if tick % 50 == 0 {
                let now = monitor_signature(&app);
                if now != signature {
                    signature = now;
                    sync(&app);
                }
            }
            // Twice a second: hide each Island whose monitor is filled by a fullscreen app or game,
            // and bring back only the ones we hid (a manual Hide from the tray stays hidden).
            if tick % 12 == 0 {
                let fs = HIDE_FULLSCREEN.load(Ordering::Relaxed).then(fullscreen::fullscreen_monitor).flatten();
                for win in islands(&app) {
                    let (Ok(p), Ok(size)) = (win.outer_position(), win.outer_size()) else { continue };
                    let cx = p.x + size.width as i32 / 2;
                    let covered = fs.is_some_and(|m| cx >= m.0 && cx < m.2 && p.y >= m.1 && p.y < m.3)
                        && !crate::voice::ACTIVE.load(Ordering::Relaxed);
                    let label = win.label().to_string();
                    if covered && win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                        auto_hidden.insert(label);
                    } else if !covered && auto_hidden.remove(&label) {
                        let _ = win.show();
                    }
                }
            }
            let Ok(c) = app.cursor_position() else { continue };
            for win in islands(&app) {
                if !win.is_visible().unwrap_or(false) {
                    continue;
                }
                let (Ok(p), Ok(size), Ok(s)) = (win.outer_position(), win.outer_size(), win.scale_factor()) else { continue };
                let Some((w, h)) = app.state::<Hits>().0.lock().unwrap().get(win.label()).copied() else { continue };
                let x0 = notch_x(ALIGN.load(Ordering::Relaxed), p.x as f64, size.width as f64, w * s, s);
                let y0 = p.y as f64 - TOP_OFFSET * s;
                let now = c.x >= x0 && c.x < x0 + w * s && c.y >= y0 && c.y < p.y as f64 + h * s;
                let label = win.label().to_string();
                if inside.get(&label) != Some(&now) {
                    inside.insert(label.clone(), now);
                    let _ = win.set_ignore_cursor_events(!now);
                    // Global event carrying the label: each Island ignores hovers meant for another monitor.
                    let _ = app.emit("island-hover", Hover { label: &label, inside: now });
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn aligns_window_and_notch() {
        use super::{notch_x, window_x};
        assert_eq!(window_x(0, 1920, 2560, 1000), 1920 + 780);
        assert_eq!(window_x(1, 1920, 2560, 1000), 1920);
        assert_eq!(window_x(2, 1920, 2560, 1000), 1920 + 1560);
        assert_eq!(notch_x(0, 100.0, 1000.0, 200.0, 1.5), 500.0);
        assert_eq!(notch_x(1, 100.0, 1000.0, 200.0, 1.5), 136.0);
        assert_eq!(notch_x(2, 100.0, 1000.0, 200.0, 1.5), 864.0);
    }

    #[test]
    fn encodes_monitor_names() {
        assert_eq!(super::encode(r"\\.\DISPLAY6"), "%5C%5C%2E%5CDISPLAY6");
    }
}
