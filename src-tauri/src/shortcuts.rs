//! Global keyboard shortcuts (PRD §11 keyboard access): one opens/closes the Island, one jumps to AI.
//! Chosen in Settings; a combination another app already owns is reported, not silently dropped.

use serde::Serialize;
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::islands;

/// Registered shortcut -> action ("toggle" | "ask"), plus the result of the last registration per action.
#[derive(Default)]
pub struct Shortcuts {
    map: Mutex<Vec<(Shortcut, &'static str)>>,
    status: Mutex<HashMap<&'static str, Result<(), String>>>,
}

#[derive(Serialize, Clone)]
struct Fired<'a> {
    label: &'a str,
    action: &'a str,
}

/// Replaces the registered shortcuts. `"off"` or empty disables an action.
pub fn apply(app: &AppHandle, toggle: &str, ask: &str, voice: &str) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let state = app.state::<Shortcuts>();
    let mut map = state.map.lock().unwrap();
    let mut status = state.status.lock().unwrap();
    map.clear();
    status.clear();
    for (action, combo) in [("toggle", toggle), ("ask", ask), ("voice", voice)] {
        if combo.is_empty() || combo == "off" {
            continue;
        }
        let result = combo
            .parse::<Shortcut>()
            .map_err(|e| e.to_string())
            .and_then(|s| gs.register(s).map(|_| s).map_err(|e| e.to_string()));
        match result {
            Ok(s) => {
                map.push((s, action));
                status.insert(action, Ok(()));
            }
            Err(e) => {
                status.insert(action, Err(e));
            }
        }
    }
}

/// Plugin handler: sends the action to the Island on the monitor under the cursor and gives it
/// keyboard focus (the user asked for it, so taking focus is expected here).
pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }
    let action = {
        let st = app.state::<Shortcuts>();
        let map = st.map.lock().unwrap();
        map.iter().find(|(s, _)| s == shortcut).map(|(_, a)| *a)
    };
    let Some(action) = action else { return };
    if action == "voice" {
        // Voice runs without taking focus, so it works on top of any app.
        crate::voice::toggle(app);
        return;
    }
    let wins = islands::islands(app);
    let cursor = app.cursor_position().ok();
    let target = wins
        .iter()
        .find(|w| {
            let (Some(c), Ok(Some(m))) = (cursor, w.current_monitor()) else { return false };
            let (p, s) = (m.position(), m.size());
            c.x >= p.x as f64 && c.x < (p.x + s.width as i32) as f64 && c.y >= p.y as f64 && c.y < (p.y + s.height as i32) as f64
        })
        .or(wins.first());
    if let Some(w) = target {
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit("shortcut", Fired { label: w.label(), action });
    }
}

#[derive(Serialize)]
pub struct Status {
    action: &'static str,
    ok: bool,
    error: Option<String>,
}

#[tauri::command]
pub fn shortcut_status(st: tauri::State<Shortcuts>) -> Vec<Status> {
    st.status
        .lock()
        .unwrap()
        .iter()
        .map(|(a, r)| Status { action: a, ok: r.is_ok(), error: r.as_ref().err().cloned() })
        .collect()
}
