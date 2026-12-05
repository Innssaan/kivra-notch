//! Gaming / fullscreen detection (PRD §3.5.1): which monitor, if any, the foreground app fills completely.

/// A rectangle as (left, top, right, bottom) in physical pixels.
pub type Rect = (i32, i32, i32, i32);

/// True when `win` covers all of `mon`. A maximized window stops at the taskbar, so it never counts;
/// borderless and exclusive fullscreen windows do.
pub fn covers(win: Rect, mon: Rect) -> bool {
    win.0 <= mon.0 && win.1 <= mon.1 && win.2 >= mon.2 && win.3 >= mon.3
}

/// The monitor rectangle that the foreground window fills, or None when nothing is fullscreen.
/// Our own windows, the desktop and the taskbar are ignored.
#[cfg(windows)]
pub fn fullscreen_monitor() -> Option<Rect> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL};
    use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId};

    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(fg, Some(&mut pid));
        if pid == std::process::id() {
            return None;
        }
        let mut class = [0u16; 64];
        let n = GetClassNameW(fg, &mut class) as usize;
        let class = String::from_utf16_lossy(&class[..n]);
        if ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].contains(&class.as_str()) {
            return None;
        }
        let mut r = RECT::default();
        GetWindowRect(fg, &mut r).ok()?;
        let mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONULL);
        if mon.is_invalid() {
            return None;
        }
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return None;
        }
        let m = mi.rcMonitor;
        let mon = (m.left, m.top, m.right, m.bottom);
        covers((r.left, r.top, r.right, r.bottom), mon).then_some(mon)
    }
}

#[cfg(not(windows))]
pub fn fullscreen_monitor() -> Option<Rect> {
    None
}

#[cfg(test)]
mod tests {
    use super::covers;

    #[test]
    fn only_full_coverage_counts() {
        let mon = (0, 0, 1920, 1080);
        assert!(covers((0, 0, 1920, 1080), mon)); // borderless fullscreen
        assert!(covers((-8, -8, 1928, 1088), mon)); // exclusive / oversized
        assert!(!covers((-8, -8, 1928, 1040), mon)); // maximized: stops at the taskbar
        assert!(!covers((100, 100, 900, 700), mon));
        let portrait = (-1080, -313, 0, 1607);
        assert!(covers((-1080, -313, 0, 1607), portrait));
        assert!(!covers((0, 0, 1920, 1080), portrait));
    }
}
