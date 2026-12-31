//! GPU / NPU engine utilisation from Windows performance counters (the same counters
//! Task Manager reads). Counter sets that do not exist on this machine (no NPU, older
//! Windows) are reported as unavailable instead of failing.
//!
//! On Windows on Snapdragon there is no `NPU Engine` counter set: Windows reports the
//! Hexagon NPU's engines under `GPU Engine`, tagged with the NPU adapter's LUID. So the
//! `GPU Engine` instances are split by LUID (from DXCore) into the GPU and NPU readings;
//! without that split the NPU's load showed up as GPU load.

use super::{AdapterUsage, EngineUtil};
use crate::hardware::DxCoreAdapterInfo;
use std::collections::BTreeMap;

/// Counter paths. `NPU Engine` is used when a machine has it; otherwise the NPU is read
/// from `GPU Engine` by LUID.
pub const NPU_PATHS: &[&str] = &["\\NPU Engine(*)\\Utilization Percentage"];
pub const GPU_PATHS: &[&str] = &["\\GPU Engine(*)\\Utilization Percentage"];

/// Memory in bytes: one instance per adapter, and one per process and adapter.
const ADAPTER_DEDICATED: &str = "\\GPU Adapter Memory(*)\\Dedicated Usage";
const ADAPTER_SHARED: &str = "\\GPU Adapter Memory(*)\\Shared Usage";
const PROCESS_DEDICATED: &str = "\\GPU Process Memory(*)\\Dedicated Usage";
const PROCESS_SHARED: &str = "\\GPU Process Memory(*)\\Shared Usage";
pub const MEMORY_PATHS: &[&str] = &[ADAPTER_DEDICATED, ADAPTER_SHARED, PROCESS_DEDICATED, PROCESS_SHARED];

/// What the PC's own power meters have counted so far, for the PCs that have them.
const METER_ENERGY: &str = "\\Energy Meter(*)\\Energy";
const METER_TIME: &str = "\\Energy Meter(*)\\Time";
pub const METER_PATHS: &[&str] = &[METER_ENERGY, METER_TIME];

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

/// `pid_8216_luid_0x00000000_0x00011CAA_phys_0` -> (`Some(8216)`, `0x00000000_0x00011caa`). The
/// instances of a whole adapter have no `pid_`.
fn memory_instance(instance: &str) -> Option<(Option<u32>, String)> {
    let s = instance.to_ascii_lowercase();
    let pid = s.strip_prefix("pid_").and_then(|r| r.split('_').next()).and_then(|p| p.parse().ok());
    let rest = &s[s.find("luid_")? + "luid_".len()..];
    Some((pid, rest.split("_phys_").next()?.to_string()))
}

/// Memory of adapter `luid` in MiB from counter `path`: of the whole adapter, or of process `pid`.
/// `None` when Windows has no such instance, which is not the same as 0.
fn memory_mb(items: &[(&str, String, f64)], path: &str, luid: &str, pid: Option<u32>) -> Option<f64> {
    items
        .iter()
        .filter(|(p, name, v)| {
            *p == path
                && v.is_finite()
                && *v >= 0.0
                && memory_instance(name).is_some_and(|(owner, l)| owner == pid && l.eq_ignore_ascii_case(luid))
        })
        .map(|(_, _, v)| v / 1_048_576.0)
        .reduce(|a, b| a + b)
}

/// One row per hardware adapter. `engines` (else the reason) and `memory` are missing while they
/// cannot be read.
fn adapter_usage(
    adapters: &[DxCoreAdapterInfo],
    engines: Result<&[(String, f64)], &str>,
    memory: Option<&[(&str, String, f64)]>,
    engine_pid: Option<u32>,
) -> Vec<AdapterUsage> {
    adapters
        .iter()
        .filter(|a| a.is_hardware)
        .filter_map(|a| a.luid.as_ref().map(|luid| (a, luid)))
        .map(|(a, luid)| {
            let util = match engines {
                // As for the totals: no instance means that no program has the adapter open.
                Ok(items) => idle_when_unused(split_engines(items, std::slice::from_ref(luid)).1),
                Err(reason) => to_util(None, reason),
            };
            let read = |path, pid| memory.and_then(|m| memory_mb(m, path, luid, pid));
            let engine = engine_pid.map(|p| (read(PROCESS_DEDICATED, Some(p)), read(PROCESS_SHARED, Some(p))));
            AdapterUsage {
                name: a.name.clone(),
                kind: a.kind.clone(),
                util,
                dedicated_mb: read(ADAPTER_DEDICATED, None),
                dedicated_total_mb: a.dedicated_mb,
                shared_mb: read(ADAPTER_SHARED, None),
                // On the Hexagon NPU, Windows counts a process's shared buffers more than once:
                // 14.2 GB for an engine while the whole NPU had 5.3 GB in use.
                engine_mb: match engine {
                    _ if a.kind.contains("NPU") => None,
                    Some((None, None)) | None => None,
                    Some((d, s)) => Some(d.unwrap_or(0.0) + s.unwrap_or(0.0)),
                },
            }
        })
        .collect()
}

/// Reading of one adapter from its `GPU Engine` instances. No instance means no process has it
/// open, which is an idle NPU or GPU, not a missing one.
pub fn idle_when_unused(engines: Vec<f64>) -> EngineUtil {
    if engines.is_empty() {
        return EngineUtil { available: true, percent: 0.0, instances: 0, reason: None };
    }
    to_util(Some(engines), "no engine readings")
}

/// Energy in joules the whole PC has used, and the meter's own clock in milliseconds. The zero
/// points mean nothing: only differences do. The meter moves about once a second, so the clock has
/// to be its own; its `Power` counter reads 0 whenever nothing moved between two readings.
///
/// Snapdragon laptops call the whole PC `SYS`. Intel's `RAPL` meters cover the processor alone,
/// which is something else, so without `SYS` there is no answer.
pub fn whole_pc_energy(items: &[(&str, String, f64)]) -> Option<(f64, f64)> {
    let read = |path| items.iter().find(|(p, name, v)| *p == path && name == "SYS" && v.is_finite() && *v > 0.0).map(|i| i.2);
    // The counter is in picowatt-hours.
    Some((read(METER_ENERGY)? * 3600.0 / 1e12, read(METER_TIME)?))
}

/// The PC's power meters, kept open between readings.
pub struct EnergyMeter(Option<imp::Query>);

impl EnergyMeter {
    pub fn open() -> Self {
        Self(imp::Query::open(METER_PATHS))
    }

    /// See `whole_pc_energy`. `None` for the first reading, and on a PC without such a meter.
    pub fn read(&mut self) -> Option<(f64, f64)> {
        whole_pc_energy(&self.0.as_mut()?.read_paths()?)
    }
}

#[cfg(windows)]
mod imp {
    use windows::core::PCWSTR;
    use windows::Win32::System::Performance::{
        PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
        PdhOpenQueryW, PDH_CSTATUS_NEW_DATA, PDH_CSTATUS_VALID_DATA, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE,
        PDH_MORE_DATA,
    };

    pub struct Query {
        handle: isize,
        counters: Vec<(&'static str, isize)>,
        primed: bool,
    }

    // PDH handles are plain integers owned by this struct.
    unsafe impl Send for Query {}

    impl Query {
        /// Opens a query with every path that exists on this machine.
        pub fn open(paths: &[&'static str]) -> Option<Self> {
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
                        counters.push((*path, c));
                    }
                }
                if counters.is_empty() {
                    PdhCloseQuery(q);
                    return None;
                }
                Some(Self { handle: q, counters, primed: false })
            }
        }

        /// Counter path, instance name and value of every instance; rate counters need two
        /// collections, so the first call is empty.
        pub fn read_paths(&mut self) -> Option<Vec<(&'static str, String, f64)>> {
            unsafe {
                if PdhCollectQueryData(self.handle) != 0 {
                    return None;
                }
                if !self.primed {
                    self.primed = true;
                    return None;
                }
                let mut out = Vec::new();
                for (path, c) in &self.counters {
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
                        // Valid data: the same as in the last reading, or new.
                        if matches!(item.FmtValue.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA) {
                            let name = item.szName.to_string().unwrap_or_default();
                            out.push((*path, name, item.FmtValue.Anonymous.doubleValue));
                        }
                    }
                }
                Some(out)
            }
        }

        /// `read_paths` for a query with one path.
        pub fn read_named(&mut self) -> Option<Vec<(String, f64)>> {
            self.read_paths().map(|v| v.into_iter().map(|(_, name, x)| (name, x)).collect())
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
        pub fn read_paths(&mut self) -> Option<Vec<(&'static str, String, f64)>> {
            None
        }
    }
}

/// What the counters say at one moment.
pub struct Reading {
    pub gpu: EngineUtil,
    pub npu: EngineUtil,
    pub adapters: Vec<AdapterUsage>,
}

/// One query per counter set, kept open between polls (rate counters need history).
pub struct UtilQueries {
    gpu: Option<imp::Query>,
    npu: Option<imp::Query>,
    memory: Option<imp::Query>,
    adapters: Vec<DxCoreAdapterInfo>,
    /// LUIDs of the NPU adapters, used to find their engines among `GPU Engine` instances.
    npu_luids: Vec<String>,
}

impl UtilQueries {
    pub fn open() -> Self {
        let adapters = crate::hardware::enumerate_dxcore_adapters();
        Self {
            gpu: imp::Query::open(GPU_PATHS),
            npu: imp::Query::open(NPU_PATHS),
            memory: imp::Query::open(MEMORY_PATHS),
            npu_luids: crate::hardware::npu_luids(&adapters),
            adapters,
        }
    }

    /// `engine_pid`: the engine whose share of each adapter's memory is wanted.
    pub fn read(&mut self, engine_pid: Option<u32>) -> Reading {
        const NO_COUNTERS: &str = "no GPU Engine performance counters on this system";
        // A rate needs two readings, so the first poll has none.
        const FIRST: &str = "collecting (first sample)";
        let have_gpu_counters = self.gpu.is_some();
        let gpu_items = self.gpu.as_mut().and_then(|q| q.read_named());
        let split = gpu_items.as_deref().map(|items| split_engines(items, &self.npu_luids));

        let gpu = if !have_gpu_counters {
            to_util(None, NO_COUNTERS)
        } else {
            match &split {
                Some((gpu_engines, _)) => to_util(Some(gpu_engines.clone()), "no GPU engine readings"),
                None => to_util(None, FIRST),
            }
        };

        let mut npu_items = None;
        let npu = if let Some(q) = self.npu.as_mut() {
            npu_items = q.read_named();
            match &npu_items {
                Some(v) => to_util(Some(v.iter().map(|(_, x)| *x).filter(|x| plausible(*x)).collect()), "no valid NPU Engine readings"),
                None => to_util(None, FIRST),
            }
        } else if self.npu_luids.is_empty() {
            to_util(None, "no NPU Engine performance counters (no NPU, or Windows without NPU counters)")
        } else if !have_gpu_counters {
            to_util(None, "no GPU Engine performance counters, where Windows reports this NPU's engines")
        } else {
            match split {
                Some((_, npu_engines)) => idle_when_unused(npu_engines),
                None => to_util(None, FIRST),
            }
        };

        let engines = gpu_items.map(|mut items| {
            items.extend(npu_items.unwrap_or_default());
            items
        });
        let memory = self.memory.as_mut().and_then(|q| q.read_paths());
        let engines = engines.as_deref().ok_or(if have_gpu_counters { FIRST } else { NO_COUNTERS });
        let adapters = adapter_usage(&self.adapters, engines, memory.as_deref(), engine_pid);
        Reading { gpu, npu, adapters }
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
        let npu = idle_when_unused(npu);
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
        assert_eq!(idle_when_unused(npu).percent, 0.0);
        // jitter just above 100% is kept and clamped
        assert_eq!(to_util(Some(gpu), "x").percent, 100.0);
        assert!(plausible(0.0) && plausible(150.0) && !plausible(150.1) && !plausible(f64::NAN));
    }

    #[test]
    fn the_whole_pc_is_read_from_sys_and_from_nothing_else() {
        // Captured on a Snapdragon X Elite, 18.1 s apart, while a model ran on the CPU.
        let at = |energy: f64, time: f64| {
            vec![
                (METER_ENERGY, "CPU_CLUSTER_0".to_string(), 192_756_307_827_726.0),
                (METER_ENERGY, "SYS".to_string(), energy),
                (METER_ENERGY, "_Total".to_string(), 2_011_950_017_687_237.0),
                (METER_TIME, "SYS".to_string(), time),
            ]
        };
        let (e0, t0) = whole_pc_energy(&at(860_129_477_764_866.0, 13_443_165_783_145.0)).unwrap();
        let (e1, t1) = whole_pc_energy(&at(860_364_806_443_547.0, 13_443_165_801_238.0)).unwrap();
        let watts = (e1 - e0) / ((t1 - t0) / 1000.0);
        assert!((watts - 46.8).abs() < 0.1, "{watts}");
        assert_eq!(whole_pc_energy(&[(METER_ENERGY, "RAPL_Package0_PKG".into(), 5.0), (METER_TIME, "RAPL_Package0_PKG".into(), 5.0)]), None);
        assert_eq!(whole_pc_energy(&[(METER_ENERGY, "SYS".into(), 5.0)]), None);
        assert_eq!(whole_pc_energy(&[]), None);
    }

    #[test]
    fn an_npu_no_process_has_open_reads_as_idle() {
        let u = idle_when_unused(vec![]);
        assert!(u.available && u.percent == 0.0 && u.reason.is_none());
        assert_eq!(idle_when_unused(vec![130.0]).percent, 100.0);
    }

    fn adapter(name: &str, kind: &str, luid: &str, dedicated_mb: u64) -> DxCoreAdapterInfo {
        DxCoreAdapterInfo {
            name: name.into(),
            kind: kind.into(),
            is_hardware: kind != "Software",
            supports_compute: true,
            supports_graphics: true,
            is_discrete_gpu: kind == "dGPU",
            is_integrated_gpu: kind == "iGPU",
            dedicated_mb: Some(dedicated_mb),
            luid: Some(luid.into()),
            driver_version: None,
        }
    }

    #[test]
    fn each_adapter_gets_its_own_load_and_memory() {
        const MB: f64 = 1_048_576.0;
        let adapters = [
            adapter("Intel UHD", "iGPU", "0x00000000_0x00018984", 128),
            adapter("RTX", "dGPU", "0x00000000_0x0000ABCD", 8192),
            adapter("Basic Render", "Software", "0x00000000_0x00018D2D", 0),
            adapter("Hexagon", "NPU / Compute", "0x00000000_0x00011D7E", 0),
        ];
        let engines = [("pid_7_luid_0x00000000_0x0000ABCD_phys_0_eng_0_engtype_Compute".to_string(), 80.0)];
        let memory = [
            (ADAPTER_DEDICATED, "luid_0x00000000_0x0000ABCD_phys_0".to_string(), 3000.0 * MB),
            (ADAPTER_SHARED, "luid_0x00000000_0x0000ABCD_phys_0".to_string(), 100.0 * MB),
            (ADAPTER_SHARED, "luid_0x00000000_0x00018984_phys_0".to_string(), 700.0 * MB),
            (PROCESS_DEDICATED, "pid_7_luid_0x00000000_0x0000ABCD_phys_0".to_string(), 2500.0 * MB),
            (PROCESS_SHARED, "pid_7_luid_0x00000000_0x0000ABCD_phys_0".to_string(), 50.0 * MB),
            (PROCESS_DEDICATED, "pid_70_luid_0x00000000_0x0000ABCD_phys_0".to_string(), 400.0 * MB),
            (ADAPTER_SHARED, "luid_0x00000000_0x00011D7E_phys_0".to_string(), 5411.0 * MB),
            (PROCESS_SHARED, "pid_7_luid_0x00000000_0x00011D7E_phys_0".to_string(), 14520.0 * MB),
        ];
        let rows = adapter_usage(&adapters, Ok(&engines), Some(&memory), Some(7));
        assert_eq!(rows.len(), 3, "the software renderer is not hardware");
        let (igpu, dgpu, npu) = (&rows[0], &rows[1], &rows[2]);
        assert_eq!((npu.shared_mb, npu.engine_mb), (Some(5411.0), None), "the engine cannot have more than the whole NPU");
        assert_eq!((dgpu.util.percent, dgpu.dedicated_mb, dgpu.shared_mb), (80.0, Some(3000.0), Some(100.0)));
        assert_eq!(dgpu.engine_mb, Some(2550.0), "only this process, not pid 70");
        // The engine never opened the integrated GPU: that is unknown, not 0 MB.
        assert_eq!((igpu.util.percent, igpu.shared_mb, igpu.dedicated_mb, igpu.engine_mb), (0.0, Some(700.0), None, None));

        let blind = &adapter_usage(&adapters, Err("collecting"), None, Some(7))[1];
        assert!(!blind.util.available && blind.util.reason.as_deref() == Some("collecting"));
        assert_eq!((blind.dedicated_mb, blind.shared_mb, blind.engine_mb), (None, None, None));
    }

    /// The GPU counter set exists on any Windows 10/11 machine with a WDDM adapter.
    #[cfg(windows)]
    #[test]
    fn reads_real_gpu_counters_if_present() {
        let mut c = UtilQueries::open();
        let me = std::process::id();
        let _ = c.read(Some(me)); // primes
        std::thread::sleep(std::time::Duration::from_millis(400));
        let Reading { gpu, npu, adapters } = c.read(Some(me));
        eprintln!("npu luids={:?} gpu={gpu:?} npu={npu:?} adapters={adapters:#?}", c.npu_luids);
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
