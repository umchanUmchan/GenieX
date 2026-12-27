//! GPU / NPU engine utilisation from Windows performance counters (the same counters
//! Task Manager reads). Counter sets that do not exist on this machine (no NPU, older
//! Windows) are reported as unavailable instead of failing.
//!
//! On Windows on Snapdragon there is no `NPU Engine` counter set: Windows reports the
//! Hexagon NPU's engines under `GPU Engine`, tagged with the NPU adapter's LUID. So the
//! `GPU Engine` instances are split by LUID (from DXCore) into the GPU and NPU readings;
//! without that split the NPU's load showed up as GPU load.

use super::EngineUtil;
use std::collections::BTreeMap;

/// Counter paths. `NPU Engine` is used when a machine has it; otherwise the NPU is read
/// from `GPU Engine` by LUID.
pub const NPU_PATHS: &[&str] = &["\\NPU Engine(*)\\Utilization Percentage"];
pub const GPU_PATHS: &[&str] = &["\\GPU Engine(*)\\Utilization Percentage"];

/// One process's share of one engine cannot pass 100%. Readings a little above it are
/// timing jitter (106% was seen), but a process that is exiting can leave one absurd
/// sample (587.5% and 1,968.5% seen on a Snapdragon X Elite). Such readings are dropped
/// instead of being clamped into a false 100%.
pub const MAX_PLAUSIBLE_PERCENT: f64 = 150.0;

pub fn plausible(v: f64) -> bool {
    v.is_finite() && (0.0..=MAX_PLAUSIBLE_PERCENT).contains(&v)
}

/// Highest value among the instances, ignoring non-finite readings.
pub fn peak(values: &[f64]) -> Option<f64> {
    values.iter().copied().filter(|v| v.is_finite()).fold(None, |m, v| Some(m.map_or(v, |x: f64| x.max(v))))
}

pub fn to_util(values: Option<Vec<f64>>, reason: &str) -> EngineUtil {
    match values.as_deref().and_then(peak) {
        Some(p) => EngineUtil {
            available: true,
            percent: p.clamp(0.0, 100.0),
            instances: values.map(|v| v.len()).unwrap_or(0),
            reason: None,
        },
        None => EngineUtil { available: false, percent: 0.0, instances: 0, reason: Some(reason.to_string()) },
    }
}

/// `pid_8216_luid_0x00000000_0x00011CAA_phys_0_eng_0_engtype_Compute`
/// -> (`0x00000000_0x00011caa`, `0x00000000_0x00011caa_phys_0_eng_0`): the adapter LUID
/// and the engine, both lower-case.
pub fn engine_of(instance: &str) -> Option<(String, String)> {
    let s = instance.to_ascii_lowercase();
    let start = s.find("luid_")? + "luid_".len();
    let rest = &s[start..];
    let luid_end = rest.find("_phys_")?;
    let engine_end = rest.find("_engtype_").unwrap_or(rest.len());
    Some((rest[..luid_end].to_string(), rest[..engine_end].to_string()))
}

/// Splits `GPU Engine` instances into GPU engines and NPU engines by adapter LUID, adding
/// up the processes that share an engine (as Task Manager does). Returns per-engine totals.
pub fn split_engines(items: &[(String, f64)], npu_luids: &[String]) -> (Vec<f64>, Vec<f64>) {
    let npu: Vec<String> = npu_luids.iter().map(|l| l.to_ascii_lowercase()).collect();
    let mut gpu_engines: BTreeMap<String, f64> = BTreeMap::new();
    let mut npu_engines: BTreeMap<String, f64> = BTreeMap::new();
    for (name, value) in items {
        if !plausible(*value) {
            continue;
        }
        match engine_of(name) {
            Some((luid, engine)) if npu.contains(&luid) => *npu_engines.entry(engine).or_default() += value,
            Some((_, engine)) => *gpu_engines.entry(engine).or_default() += value,
            None => *gpu_engines.entry(name.clone()).or_default() += value,
        }
    }
    (gpu_engines.into_values().collect(), npu_engines.into_values().collect())
}

/// NPU reading from its `GPU Engine` instances. No instance means no process has the NPU
/// open, which is an idle NPU, not a missing one.
pub fn npu_from_gpu_engines(engines: Vec<f64>) -> EngineUtil {
    if engines.is_empty() {
        return EngineUtil { available: true, percent: 0.0, instances: 0, reason: None };
    }
    to_util(Some(engines), "no NPU engine readings")
}

#[cfg(windows)]
mod imp {
    use windows::core::PCWSTR;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
        PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_MORE_DATA,
    };

    pub struct Query {
        handle: isize,
        counters: Vec<(String, isize)>,
        primed: bool,
    }

    // PDH handles are plain integers owned by this struct.
    unsafe impl Send for Query {}

    impl Query {
        /// Opens a query with every path that exists on this machine.
        pub fn open(paths: &[&str]) -> Option<Self> {
            unsafe {
                let mut q = 0isize;
                if PdhOpenQueryW(PCWSTR::null(), 0, &mut q) != 0 {
                    return None;
                }
                let mut counters = Vec::new();
                for path in paths {
                    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
                    let mut c = 0isize;
                    if PdhAddEnglishCounterW(q, PCWSTR(wide.as_ptr()), 0, &mut c) == 0 {
                        counters.push((path.to_string(), c));
                    }
                }
                if counters.is_empty() {
                    PdhCloseQuery(q);
                    return None;
                }
                Some(Self { handle: q, counters, primed: false })
            }
        }

        /// Instance name and value of every instance; rate counters need two
        /// collections, so the first call is empty.
        pub fn read_named(&mut self) -> Option<Vec<(String, f64)>> {
            unsafe {
                if PdhCollectQueryData(self.handle) != 0 {
                    return None;
                }
                if !self.primed {
                    self.primed = true;
                    return None;
                }
                let mut out = Vec::new();
                for (_, c) in &self.counters {
                    let (mut size, mut count) = (0u32, 0u32);
                    let st = PdhGetFormattedCounterArrayW(*c, PDH_FMT_DOUBLE, &mut size, &mut count, None);
                    if st != PDH_MORE_DATA || size == 0 {
                        continue;
                    }
                    let mut buf = vec![0u8; size as usize];
                    let items = buf.as_mut_ptr() as *mut PDH_FMT_COUNTERVALUE_ITEM_W;
                    let st = PdhGetFormattedCounterArrayW(*c, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items));
                    if st != 0 {
                        continue;
                    }
                    for i in 0..count as usize {
                        let item = &*items.add(i);
                        if item.FmtValue.CStatus == 0 {
                            let name = item.szName.to_string().unwrap_or_default();
                            out.push((name, item.FmtValue.Anonymous.doubleValue));
                        }
                    }
                }
                Some(out)
            }
        }

        /// Values of every instance (see `read_named`).
        pub fn read(&mut self) -> Option<Vec<f64>> {
            self.read_named().map(|v| v.into_iter().map(|(_, x)| x).collect())
        }
    }

    impl Drop for Query {
        fn drop(&mut self) {
            unsafe {
                PdhCloseQuery(self.handle);
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct Query;
    impl Query {
        pub fn open(_paths: &[&str]) -> Option<Self> {
            None
        }
        pub fn read_named(&mut self) -> Option<Vec<(String, f64)>> {
            None
        }
        pub fn read(&mut self) -> Option<Vec<f64>> {
            None
        }
    }
}

/// One query per engine kind, kept open between polls (rate counters need history).
pub struct UtilQueries {
    gpu: Option<imp::Query>,
    npu: Option<imp::Query>,
    /// LUIDs of the NPU adapters, used to find their engines among `GPU Engine` instances.
    npu_luids: Vec<String>,
}

impl UtilQueries {
    pub fn open() -> Self {
        Self::open_with(crate::hardware::npu_adapter_luids())
    }

    pub fn open_with(npu_luids: Vec<String>) -> Self {
        Self { gpu: imp::Query::open(GPU_PATHS), npu: imp::Query::open(NPU_PATHS), npu_luids }
    }

    pub fn read(&mut self) -> (EngineUtil, EngineUtil) {
        let have_gpu_counters = self.gpu.is_some();
        let split = self
            .gpu
            .as_mut()
            .and_then(|q| q.read_named())
            .map(|items| split_engines(&items, &self.npu_luids));

        let gpu = if !have_gpu_counters {
            to_util(None, "no GPU Engine performance counters on this system")
        } else {
            match &split {
                Some((gpu_engines, _)) => to_util(Some(gpu_engines.clone()), "no GPU engine readings"),
                None => to_util(None, "collecting (first sample)"),
            }
        };

        let npu = if let Some(q) = self.npu.as_mut() {
            match q.read() {
                Some(v) => to_util(Some(v.into_iter().filter(|x| plausible(*x)).collect()), "no valid NPU Engine readings"),
                None => to_util(None, "collecting (first sample)"),
            }
        } else if self.npu_luids.is_empty() {
            to_util(None, "no NPU Engine performance counters (no NPU, or Windows without NPU counters)")
        } else if !have_gpu_counters {
            to_util(None, "no GPU Engine performance counters, where Windows reports this NPU's engines")
        } else {
            match split {
                Some((_, npu_engines)) => npu_from_gpu_engines(npu_engines),
                None => to_util(None, "collecting (first sample)"),
            }
        };
        (gpu, npu)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peak_ignores_non_finite_and_empty() {
        assert_eq!(peak(&[3.0, 41.5, 7.0]), Some(41.5));
        assert_eq!(peak(&[f64::NAN, 2.0]), Some(2.0));
        assert_eq!(peak(&[]), None);
    }

    #[test]
    fn utilisation_falls_back_with_a_reason() {
        let u = to_util(Some(vec![12.0, 140.0]), "x");
        assert!(u.available && u.percent == 100.0 && u.instances == 2, "clamped to 100%: {u:?}");
        let none = to_util(None, "no NPU");
        assert!(!none.available && none.reason.as_deref() == Some("no NPU"));
        assert!(!to_util(Some(vec![]), "empty").available);
    }

    #[test]
    fn engine_is_parsed_from_a_real_instance_name() {
        // Captured on a Snapdragon X Elite while geniex ran a QAIRT model on the NPU.
        let (luid, engine) =
            engine_of("pid_8216_luid_0x00000000_0x00011CAA_phys_0_eng_0_engtype_Compute").unwrap();
        assert_eq!(luid, "0x00000000_0x00011caa");
        assert_eq!(engine, "0x00000000_0x00011caa_phys_0_eng_0");
        assert_eq!(engine_of("not an engine instance"), None);
    }

    #[test]
    fn npu_engines_are_split_out_of_gpu_engine_by_luid() {
        let items = vec![
            // two processes on the NPU's compute engine: added up (Task Manager style)
            ("pid_8216_luid_0x00000000_0x00011CAA_phys_0_eng_0_engtype_Compute".to_string(), 60.0),
            ("pid_9999_luid_0x00000000_0x00011CAA_phys_0_eng_0_engtype_Compute".to_string(), 25.0),
            // Adreno: 3D drawing the UI, idle compute
            ("pid_5376_luid_0x00000000_0x00010D5B_phys_0_eng_0_engtype_3D".to_string(), 3.0),
            ("pid_1234_luid_0x00000000_0x00010D5B_phys_0_eng_0_engtype_3D".to_string(), 1.5),
            ("pid_5376_luid_0x00000000_0x00010D5B_phys_0_eng_1_engtype_Compute".to_string(), 0.0),
            ("pid_1_luid_0x00000000_0x00010D5B_phys_0_eng_2_engtype_VideoProcessing".to_string(), f64::NAN),
        ];
        // DXCore reports upper-case hex; counter names may be either case.
        let (gpu, npu) = split_engines(&items, &["0x00000000_0x00011CAA".to_string()]);
        assert_eq!(npu, vec![85.0]);
        assert_eq!(peak(&gpu), Some(4.5), "the NPU's load must not show up as GPU load");
        let npu = npu_from_gpu_engines(npu);
        assert!(npu.available && npu.percent == 85.0 && npu.instances == 1);
    }

    #[test]
    fn without_an_npu_luid_everything_stays_gpu() {
        let items = vec![("pid_1_luid_0x00000000_0x00011CAA_phys_0_eng_0_engtype_Compute".to_string(), 40.0)];
        let (gpu, npu) = split_engines(&items, &[]);
        assert_eq!((gpu, npu), (vec![40.0], vec![]));
    }

    #[test]
    fn an_absurd_reading_from_an_exiting_process_is_dropped() {
        // Captured when a GGUF run on the NPU ended: the process's last NPU sample.
        let items = vec![
            ("pid_29996_luid_0x00000000_0x00011CAA_phys_0_eng_0_engtype_Compute".to_string(), 1968.5),
            ("pid_5376_luid_0x00000000_0x00010D5B_phys_0_eng_0_engtype_3D".to_string(), 106.0),
            ("pid_7_luid_0x00000000_0x00010D5B_phys_0_eng_1_engtype_Compute".to_string(), -3.0),
        ];
        let (gpu, npu) = split_engines(&items, &["0x00000000_0x00011CAA".to_string()]);
        assert!(npu.is_empty(), "not a false 100%: {npu:?}");
        assert_eq!(npu_from_gpu_engines(npu).percent, 0.0);
        // jitter just above 100% is kept and clamped
        assert_eq!(to_util(Some(gpu), "x").percent, 100.0);
        assert!(plausible(0.0) && plausible(150.0) && !plausible(150.1) && !plausible(f64::NAN));
    }

    #[test]
    fn an_npu_no_process_has_open_reads_as_idle() {
        let u = npu_from_gpu_engines(vec![]);
        assert!(u.available && u.percent == 0.0 && u.reason.is_none());
        assert_eq!(npu_from_gpu_engines(vec![130.0]).percent, 100.0);
    }

    /// The GPU counter set exists on any Windows 10/11 machine with a WDDM adapter.
    #[cfg(windows)]
    #[test]
    fn reads_real_gpu_counters_if_present() {
        let mut c = UtilQueries::open();
        let _ = c.read(); // primes
        std::thread::sleep(std::time::Duration::from_millis(400));
        let (gpu, npu) = c.read();
        eprintln!("npu luids={:?} gpu={gpu:?} npu={npu:?}", c.npu_luids);
        if gpu.available {
            assert!((0.0..=100.0).contains(&gpu.percent));
        }
        // A machine without an NPU must not claim one.
        if !npu.available {
            assert!(npu.reason.is_some());
        }
        if c.npu_luids.is_empty() && c.npu.is_none() {
            assert!(!npu.available);
        }
    }
}
