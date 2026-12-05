//! GPU load and dedicated memory from the same Windows performance counters Task Manager reads
//! ("GPU Engine" and "GPU Adapter Memory"): works for any vendor, no driver SDK.

use std::collections::HashMap;
use windows::core::w;
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W,
    PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PDH_MORE_DATA,
};

pub struct Gpu {
    query: PDH_HQUERY,
    engines: PDH_HCOUNTER,
    memory: PDH_HCOUNTER,
}

// The handles are only used under SysMon's mutex.
unsafe impl Send for Gpu {}

impl Gpu {
    pub fn open() -> Option<Self> {
        unsafe {
            let mut query = PDH_HQUERY::default();
            if PdhOpenQueryW(None, 0, &mut query) != 0 {
                return None;
            }
            let (mut engines, mut memory) = (PDH_HCOUNTER::default(), PDH_HCOUNTER::default());
            let ok = PdhAddEnglishCounterW(query, w!("\\GPU Engine(*)\\Utilization Percentage"), 0, &mut engines) == 0
                && PdhAddEnglishCounterW(query, w!("\\GPU Adapter Memory(*)\\Dedicated Usage"), 0, &mut memory) == 0;
            if !ok {
                let _ = PdhCloseQuery(query);
                return None;
            }
            let _ = PdhCollectQueryData(query); // utilization is a rate: the first sample only sets the baseline
            Some(Self { query, engines, memory })
        }
    }

    /// (load 0–100, dedicated memory in use in bytes), measured since the previous call.
    pub fn sample(&mut self) -> Option<(f64, u64)> {
        unsafe {
            if PdhCollectQueryData(self.query) != 0 {
                return None;
            }
        }
        let load = busiest_engine(&read(self.engines));
        let mem = read(self.memory).into_iter().map(|(_, v)| v).fold(0.0, f64::max);
        Some((load, mem as u64))
    }
}

impl Drop for Gpu {
    fn drop(&mut self) {
        unsafe {
            let _ = PdhCloseQuery(self.query);
        }
    }
}

/// Every instance of a wildcard counter as (instance name, value).
fn read(counter: PDH_HCOUNTER) -> Vec<(String, f64)> {
    unsafe {
        let (mut size, mut count) = (0u32, 0u32);
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, None) != PDH_MORE_DATA {
            return Vec::new();
        }
        // u64 buffer keeps the items 8-byte aligned.
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let items = buf.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items)) != 0 {
            return Vec::new();
        }
        std::slice::from_raw_parts(items, count as usize)
            .iter()
            .filter(|i| i.FmtValue.CStatus == 0)
            .map(|i| (i.szName.to_string().unwrap_or_default(), i.FmtValue.Anonymous.doubleValue))
            .collect()
    }
}

/// Task Manager's GPU %: add up every process on each engine, report the busiest engine.
/// Instance names look like "pid_1234_luid_0x0_0xD1F5_phys_0_eng_3_engtype_3D".
fn busiest_engine(items: &[(String, f64)]) -> f64 {
    let mut per_engine: HashMap<&str, f64> = HashMap::new();
    for (name, v) in items {
        let key = name.find("luid_").map_or(name.as_str(), |i| &name[i..]);
        *per_engine.entry(key).or_default() += v;
    }
    per_engine.into_values().fold(0.0, f64::max).min(100.0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn sums_processes_per_engine_and_takes_the_busiest() {
        let s = |n: &str, v| (n.to_string(), v);
        let items = [
            s("pid_10_luid_0x0_0xD1F5_phys_0_eng_0_engtype_3D", 30.0),
            s("pid_22_luid_0x0_0xD1F5_phys_0_eng_0_engtype_3D", 25.0),
            s("pid_10_luid_0x0_0xD1F5_phys_0_eng_3_engtype_VideoDecode", 40.0),
            s("pid_7_luid_0x0_0xA000_phys_0_eng_0_engtype_3D", 5.0),
        ];
        assert_eq!(super::busiest_engine(&items), 55.0);
        assert_eq!(super::busiest_engine(&[]), 0.0);
    }
}
