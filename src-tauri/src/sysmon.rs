//! System Center (PRD §5.4): CPU, RAM, disks, network, battery. Sampled only while the page asks for it.
//! GPU load and dedicated memory come from Windows performance counters (gpu.rs); temperatures are not reported.

use serde::Serialize;
use std::{sync::Mutex, time::Instant};
use sysinfo::{Disks, Networks, System};

pub struct SysMon(pub Mutex<State>);

pub struct State {
    sys: System,
    nets: Networks,
    last_net: Instant,
    /// None when the counters are missing (old driver, remote session): the UI says "not available".
    gpu: Option<crate::gpu::Gpu>,
}

impl Default for State {
    fn default() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_usage(); // first sample; usage is measured between two refreshes
        Self { sys, nets: Networks::new_with_refreshed_list(), last_net: Instant::now(), gpu: crate::gpu::Gpu::open() }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    mount: String,
    used: u64,
    total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    percent: u8,
    charging: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    cpu: f32,
    cores: usize,
    mem_used: u64,
    mem_total: u64,
    disks: Vec<Disk>,
    /// Bytes per second since the previous call.
    net_down: u64,
    net_up: u64,
    battery: Option<Battery>,
    uptime_s: u64,
    gpu: Option<GpuLoad>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuLoad {
    load: f64,
    mem_used: u64,
}

#[cfg(windows)]
fn battery() -> Option<Battery> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut s).ok()? };
    // 128 = no system battery, 255 = unknown: report "not available" rather than a made-up value.
    if s.BatteryFlag & 128 != 0 || s.BatteryLifePercent == 255 {
        return None;
    }
    Some(Battery { percent: s.BatteryLifePercent, charging: s.ACLineStatus == 1 })
}

#[cfg(not(windows))]
fn battery() -> Option<Battery> {
    None
}

#[tauri::command]
pub fn sys_stats(mon: tauri::State<SysMon>) -> Stats {
    let mut st = mon.0.lock().unwrap();
    st.sys.refresh_cpu_usage();
    st.sys.refresh_memory();
    st.nets.refresh(true);
    let secs = st.last_net.elapsed().as_secs_f64().max(0.001);
    st.last_net = Instant::now();
    let (down, up) = st.nets.iter().fold((0u64, 0u64), |(d, u), (_, n)| (d + n.received(), u + n.transmitted()));

    let disks = Disks::new_with_refreshed_list()
        .iter()
        .filter(|d| d.total_space() > 0)
        .map(|d| Disk {
            mount: d.mount_point().to_string_lossy().trim_end_matches('\\').to_string(),
            used: d.total_space() - d.available_space(),
            total: d.total_space(),
        })
        .collect();

    Stats {
        cpu: st.sys.global_cpu_usage(),
        cores: st.sys.cpus().len(),
        mem_used: st.sys.used_memory(),
        mem_total: st.sys.total_memory(),
        disks,
        net_down: (down as f64 / secs) as u64,
        net_up: (up as f64 / secs) as u64,
        battery: battery(),
        uptime_s: System::uptime(),
        gpu: st.gpu.as_mut().and_then(|g| g.sample()).map(|(load, mem_used)| GpuLoad { load, mem_used }),
    }
}
