//! GPU / NPU engine utilisation from Windows performance counters (the same counters
//! Task Manager reads). Counter sets that do not exist on this machine (no NPU, older
//! Windows) are reported as unavailable instead of failing.

use super::EngineUtil;

/// Counter paths, in order of preference. `NPU Engine` is the counter set Task Manager
/// uses for NPUs on Windows 11 24H2+; it was not validated on Snapdragon hardware.
pub const NPU_PATHS: &[&str] = &["\\NPU Engine(*)\\Utilization Percentage"];
pub const GPU_PATHS: &[&str] = &["\\GPU Engine(*)\\Utilization Percentage"];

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

        /// Values of every instance; rate counters need two collections, so the first call is empty.
        pub fn read(&mut self) -> Option<Vec<f64>> {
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
                            out.push(item.FmtValue.Anonymous.doubleValue);
                        }
                    }
                }
                Some(out)
            }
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
        pub fn read(&mut self) -> Option<Vec<f64>> {
            None
        }
    }
}

/// One query per engine kind, kept open between polls (rate counters need history).
pub struct UtilQueries {
    gpu: Option<imp::Query>,
    npu: Option<imp::Query>,
}

impl UtilQueries {
    pub fn open() -> Self {
        Self { gpu: imp::Query::open(GPU_PATHS), npu: imp::Query::open(NPU_PATHS) }
    }

    pub fn read(&mut self) -> (EngineUtil, EngineUtil) {
        let gpu = match self.gpu.as_mut() {
            Some(q) => to_util(q.read(), "collecting (first sample)"),
            None => to_util(None, "no GPU Engine performance counters on this system"),
        };
        let npu = match self.npu.as_mut() {
            Some(q) => to_util(q.read(), "collecting (first sample)"),
            None => to_util(None, "no NPU Engine performance counters (no NPU, or Windows without NPU counters)"),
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

    /// The GPU counter set exists on any Windows 10/11 machine with a WDDM adapter.
    #[cfg(windows)]
    #[test]
    fn reads_real_gpu_counters_if_present() {
        let mut c = UtilQueries::open();
        let _ = c.read(); // primes
        std::thread::sleep(std::time::Duration::from_millis(400));
        let (gpu, npu) = c.read();
        eprintln!("gpu={gpu:?} npu={npu:?}");
        if gpu.available {
            assert!((0.0..=100.0).contains(&gpu.percent));
        }
        // A machine without an NPU must not claim one.
        if !npu.available {
            assert!(npu.reason.is_some());
        }
    }
}
