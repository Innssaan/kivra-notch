//! Game controller batteries. PlayStation pads (DualShock 4, DualSense) report battery in their HID
//! input reports, which Windows does not surface, so they are read directly; reading is passive (no
//! feature reports are sent, so the controller's mode is never changed). Xbox pads report a coarse
//! level through XInput. Scanned every 20 s; emits events on connect and on low battery.

use serde::Serialize;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager};

const SONY: u16 = 0x054C;
const DUALSENSE: &[u16] = &[0x0CE6, 0x0DF2];
const DS4: &[u16] = &[0x05C4, 0x09CC, 0x0BA0];
pub const LOW_PERCENT: u8 = 20;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Controller {
    pub id: String,
    pub name: String,
    /// "usb" | "bluetooth" | "wireless"
    pub connection: &'static str,
    /// 0–100 when the pad reports a percentage.
    pub percent: Option<u8>,
    /// Coarse level for Xbox pads: "empty" | "low" | "medium" | "full".
    pub level: Option<&'static str>,
    pub charging: bool,
}

pub struct Devices(pub Mutex<Vec<Controller>>);

/// Battery from one Sony input report: (percent, charging, connection). None for reports without
/// battery data (e.g. the short Bluetooth report a pad sends before a game enables full reports).
pub fn parse_sony(pid: u16, r: &[u8]) -> Option<(u8, bool, &'static str)> {
    if DUALSENSE.contains(&pid) {
        let (b, conn) = match r.first()? {
            0x01 if r.len() >= 64 => (r[53], "usb"),
            0x31 if r.len() >= 78 => (r[54], "bluetooth"),
            _ => return None,
        };
        let level = b & 0x0F;
        let status = b >> 4; // 0 discharging, 1 charging, 2 full
        let pct = if status == 2 { 100 } else { (level * 10 + 5).min(100) };
        return Some((pct, status == 1, conn));
    }
    if DS4.contains(&pid) {
        let (b, conn) = match r.first()? {
            0x01 if r.len() >= 64 => (r[30], "usb"),
            0x11 if r.len() >= 78 => (r[32], "bluetooth"),
            _ => return None,
        };
        let level = b & 0x0F;
        let cable = b & 0x10 != 0;
        let pct = if cable {
            if level >= 11 { 100 } else { (level * 10).min(100) }
        } else {
            (level * 10 + 5).min(100)
        };
        return Some((pct, cable && level < 11, conn));
    }
    None
}

fn sony_name(pid: u16) -> &'static str {
    if DUALSENSE.contains(&pid) {
        "DualSense"
    } else {
        "DualShock 4"
    }
}

fn scan_sony(api: &mut hidapi::HidApi) -> Vec<Controller> {
    let _ = api.refresh_devices();
    let mut out: Vec<Controller> = Vec::new();
    for d in api.device_list() {
        let pid = d.product_id();
        if d.vendor_id() != SONY || !(DUALSENSE.contains(&pid) || DS4.contains(&pid)) {
            continue;
        }
        if d.usage_page() != 0x01 || d.usage() != 0x05 {
            continue; // only the gamepad collection carries input reports
        }
        let id = d.path().to_string_lossy().to_string();
        if out.iter().any(|c| c.id == id) {
            continue;
        }
        let mut found = None;
        // Opening can fail when another app (e.g. HidHide) hides the pad; then it is simply not listed.
        if let Ok(dev) = d.open_device(api) {
            let mut buf = [0u8; 128];
            for _ in 0..6 {
                match dev.read_timeout(&mut buf, 250) {
                    Ok(n) if n > 0 => {
                        if let Some(v) = parse_sony(pid, &buf[..n]) {
                            found = Some(v);
                            break;
                        }
                    }
                    _ => {}
                }
            }
            let (percent, charging, connection) = match found {
                Some((p, c, conn)) => (Some(p), c, conn),
                None => (None, false, "bluetooth"),
            };
            out.push(Controller {
                id,
                name: d.product_string().filter(|s| !s.is_empty() && *s != "Wireless Controller").unwrap_or(sony_name(pid)).to_string(),
                connection,
                percent,
                level: None,
                charging,
            });
        }
    }
    out
}

#[cfg(windows)]
fn scan_xbox() -> Vec<Controller> {
    use windows::Win32::UI::Input::XboxController::{
        XInputGetBatteryInformation, XInputGetState, BATTERY_DEVTYPE_GAMEPAD, BATTERY_LEVEL_EMPTY, BATTERY_LEVEL_FULL,
        BATTERY_LEVEL_LOW, BATTERY_TYPE_ALKALINE, BATTERY_TYPE_NIMH, XINPUT_BATTERY_INFORMATION, XINPUT_STATE,
    };
    let mut out = Vec::new();
    for i in 0..4u32 {
        let mut state = XINPUT_STATE::default();
        if unsafe { XInputGetState(i, &mut state) } != 0 {
            continue;
        }
        let mut info = XINPUT_BATTERY_INFORMATION::default();
        if unsafe { XInputGetBatteryInformation(i, BATTERY_DEVTYPE_GAMEPAD, &mut info) } != 0 {
            continue;
        }
        // Wired and virtual pads (e.g. DS4Windows' emulated Xbox 360) have no battery to show.
        if info.BatteryType != BATTERY_TYPE_ALKALINE && info.BatteryType != BATTERY_TYPE_NIMH {
            continue;
        }
        let level = match info.BatteryLevel {
            l if l == BATTERY_LEVEL_EMPTY => "empty",
            l if l == BATTERY_LEVEL_LOW => "low",
            l if l == BATTERY_LEVEL_FULL => "full",
            _ => "medium",
        };
        out.push(Controller {
            id: format!("xinput-{i}"),
            name: format!("Xbox Controller {}", i + 1),
            connection: "wireless",
            percent: None,
            level: Some(level),
            charging: false,
        });
    }
    out
}

#[cfg(not(windows))]
fn scan_xbox() -> Vec<Controller> {
    Vec::new()
}

/// True when a controller's battery counts as low.
pub fn is_low(c: &Controller) -> bool {
    !c.charging && (c.percent.is_some_and(|p| p <= LOW_PERCENT) || matches!(c.level, Some("low" | "empty")))
}

pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(mut api) = hidapi::HidApi::new() else { return };
        let mut known: HashMap<String, bool> = HashMap::new(); // id -> was low
        loop {
            let mut list = scan_sony(&mut api);
            list.extend(scan_xbox());
            for c in &list {
                match known.get(&c.id) {
                    None => {
                        let _ = app.emit("device-connected", c);
                    }
                    Some(false) if is_low(c) => {
                        let _ = app.emit("device-low", c);
                    }
                    _ => {}
                }
            }
            known = list.iter().map(|c| (c.id.clone(), is_low(c))).collect();
            *app.state::<Devices>().0.lock().unwrap() = list;
            let _ = app.emit("devices-changed", ());
            std::thread::sleep(Duration::from_secs(20));
        }
    });
}

#[tauri::command]
pub fn devices_list(d: tauri::State<Devices>) -> Vec<Controller> {
    d.0.lock().unwrap().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(id: u8, len: usize, at: usize, b: u8) -> Vec<u8> {
        let mut r = vec![0u8; len];
        r[0] = id;
        r[at] = b;
        r
    }

    #[test]
    fn dualsense_usb_and_bluetooth() {
        assert_eq!(parse_sony(0x0CE6, &report(0x01, 64, 53, 0x07)), Some((75, false, "usb")));
        assert_eq!(parse_sony(0x0CE6, &report(0x31, 78, 54, 0x14)), Some((45, true, "bluetooth")));
        assert_eq!(parse_sony(0x0CE6, &report(0x31, 78, 54, 0x2A)), Some((100, false, "bluetooth"))); // full
        assert_eq!(parse_sony(0x0CE6, &report(0x01, 10, 0, 0x01)), None); // short BT report: no battery
    }

    #[test]
    fn ds4_usb_and_bluetooth() {
        assert_eq!(parse_sony(0x09CC, &report(0x11, 78, 32, 0x07)), Some((75, false, "bluetooth")));
        assert_eq!(parse_sony(0x09CC, &report(0x01, 64, 30, 0x15)), Some((50, true, "usb"))); // cable, charging
        assert_eq!(parse_sony(0x09CC, &report(0x01, 64, 30, 0x1B)), Some((100, false, "usb"))); // cable, full
        assert_eq!(parse_sony(0x1234, &report(0x01, 64, 30, 0x07)), None);
    }

    #[test]
    fn low_battery_rules() {
        let c = |percent, level, charging| Controller { id: "x".into(), name: "x".into(), connection: "usb", percent, level, charging };
        assert!(is_low(&c(Some(15), None, false)));
        assert!(!is_low(&c(Some(15), None, true)));
        assert!(!is_low(&c(Some(60), None, false)));
        assert!(is_low(&c(None, Some("low"), false)));
    }
}
