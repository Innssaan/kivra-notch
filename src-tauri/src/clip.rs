//! Clipboard history (PRD §5.5): text only, kept in memory (never written to disk), last 30 items.
//! Items that password managers mark as private are never recorded.

use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

pub const MAX_ITEMS: usize = 30;
const MAX_CHARS: usize = 10_000;

/// Settings → "Clipboard history". Updated by islands::sync when settings change.
pub static ENABLED: AtomicBool = AtomicBool::new(true);

pub struct Clips(pub Mutex<VecDeque<String>>);

/// Adds `text` to the front, moving an existing copy up instead of duplicating it.
pub fn push(list: &mut VecDeque<String>, text: String) {
    if text.trim().is_empty() || text.chars().count() > MAX_CHARS {
        return;
    }
    list.retain(|x| x != &text);
    list.push_front(text);
    list.truncate(MAX_ITEMS);
}

#[cfg(windows)]
mod win {
    use windows::core::w;
    use windows::Win32::Foundation::{HANDLE, HGLOBAL};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable, OpenClipboard,
        RegisterClipboardFormatW,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;

    pub fn sequence() -> u32 {
        unsafe { GetClipboardSequenceNumber() }
    }

    unsafe fn dword(format: u32) -> Option<u32> {
        let h: HANDLE = GetClipboardData(format).ok()?;
        let p = GlobalLock(HGLOBAL(h.0)) as *const u32;
        if p.is_null() {
            return None;
        }
        let v = *p;
        let _ = GlobalUnlock(HGLOBAL(h.0));
        Some(v)
    }

    /// Current clipboard text, or None when there is none or it is marked private.
    pub fn read_text() -> Option<String> {
        unsafe {
            OpenClipboard(None).ok()?;
            let result = (|| {
                // Formats password managers set so clipboard tools skip their content.
                let exclude = RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing"));
                let viewer_ignore = RegisterClipboardFormatW(w!("Clipboard Viewer Ignore"));
                if IsClipboardFormatAvailable(exclude).is_ok() || IsClipboardFormatAvailable(viewer_ignore).is_ok() {
                    return None;
                }
                for name in [w!("CanIncludeInClipboardHistory"), w!("CanUploadToCloudClipboard")] {
                    let f = RegisterClipboardFormatW(name);
                    if IsClipboardFormatAvailable(f).is_ok() && dword(f) == Some(0) {
                        return None;
                    }
                }
                let h: HANDLE = GetClipboardData(CF_UNICODETEXT).ok()?;
                let p = GlobalLock(HGLOBAL(h.0)) as *const u16;
                if p.is_null() {
                    return None;
                }
                let mut len = 0usize;
                while *p.add(len) != 0 && len < 200_000 {
                    len += 1;
                }
                let text = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
                let _ = GlobalUnlock(HGLOBAL(h.0));
                Some(text)
            })();
            let _ = CloseClipboard();
            result
        }
    }
}

/// Watches the clipboard sequence number (cheap) and records new text while history is on.
pub fn watch(app: AppHandle) {
    #[cfg(windows)]
    std::thread::spawn(move || {
        let mut seen = win::sequence();
        loop {
            std::thread::sleep(Duration::from_millis(400));
            let seq = win::sequence();
            if seq == seen {
                continue;
            }
            seen = seq;
            if !ENABLED.load(Ordering::Relaxed) {
                continue;
            }
            if let Some(text) = win::read_text() {
                push(&mut app.state::<Clips>().0.lock().unwrap(), text);
                let _ = app.emit("clipboard-changed", ());
            }
        }
    });
}

#[tauri::command]
pub fn clip_list(clips: tauri::State<Clips>) -> Vec<String> {
    if !ENABLED.load(Ordering::Relaxed) {
        return vec![];
    }
    clips.0.lock().unwrap().iter().cloned().collect()
}

#[tauri::command]
pub fn clip_clear(app: AppHandle, clips: tauri::State<Clips>) {
    clips.0.lock().unwrap().clear();
    let _ = app.emit("clipboard-changed", ());
}

/// Called when history is switched off: forget everything at once.
pub fn set_enabled(app: &AppHandle, on: bool) {
    let was = ENABLED.swap(on, Ordering::Relaxed);
    if was && !on {
        app.state::<Clips>().0.lock().unwrap().clear();
        let _ = app.emit("clipboard-changed", ());
    }
}

/// Opens the Windows snipping overlay (Win+Shift+S). Nothing is captured until the user selects an area.
#[tauri::command]
pub fn screenshot() -> Result<(), String> {
    std::process::Command::new("explorer.exe").arg("ms-screenclip:").spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupes_caps_and_skips_blank() {
        let mut l = VecDeque::new();
        push(&mut l, "a".into());
        push(&mut l, "b".into());
        push(&mut l, "a".into());
        assert_eq!(l, ["a", "b"]);
        push(&mut l, "   ".into());
        assert_eq!(l.len(), 2);
        for i in 0..40 {
            push(&mut l, i.to_string());
        }
        assert_eq!(l.len(), MAX_ITEMS);
        assert_eq!(l[0], "39");
    }
}
