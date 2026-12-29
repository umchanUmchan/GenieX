use serde::Serialize;
use std::path::PathBuf;
use sysinfo::System;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DxCoreAdapterInfo {
    pub name: String,
    pub kind: String, // "NPU / Compute" | "dGPU" | "iGPU" | "GPU" | "Software"
    pub is_hardware: bool,
    pub supports_compute: bool,
    pub supports_graphics: bool,
    /// A separate graphics card, not one built into the processor (see `is_discrete_gpu`).
    pub is_discrete_gpu: bool,
    /// A GPU built into the processor that models may be tried on (see `is_integrated_gpu`).
    pub is_integrated_gpu: bool,
    /// The adapter's own memory. Small and not meaningful for integrated GPUs.
    pub dedicated_mb: Option<u64>,
    /// Adapter LUID as `0xHIGH_0xLOW`, the form Windows uses in `GPU Engine` counter
    /// instance names (`..._luid_0x00000000_0x00011CAA_phys_0_eng_0_...`).
    pub luid: Option<String>,
    /// `31.0.101.4502`, as Device Manager shows it.
    pub driver_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub os_name: String,
    pub os_version: String,
    pub arch: String,
    pub is_wos_arm64: bool,
    /// "25H2"; `os_version` has the build number.
    pub os_release: Option<String>,
    /// Maker and model of the PC. Nothing here identifies one PC: no serial number, no names.
    pub pc_model: Option<String>,
    pub bios_version: Option<String>,
    pub cpu_brand: String,
    pub physical_cores: Option<usize>,
    pub logical_cores: usize,
    /// Clock as Windows reports it, usually the base clock.
    pub cpu_mhz: Option<u64>,
    /// Instruction sets that decide how fast a model runs on the CPU.
    pub cpu_features: Vec<String>,
    pub total_ram_gb: f64,
    pub used_ram_gb: f64,
    pub adapters: Vec<DxCoreAdapterInfo>,
    pub geniex_detected: bool,
    pub geniex_path: Option<String>,
    pub x64_runtime_dir: String,
    pub x64_runtime_ready: bool,
}

pub fn total_ram_bytes() -> u64 {
    let mut sys = System::new();
    sys.refresh_memory();
    sys.total_memory()
}

pub fn probe_hardware() -> HardwareInfo {
    let mut sys = System::new_all();
    sys.refresh_all();

    let os_name = System::name().unwrap_or_else(|| std::env::consts::OS.to_string());
    let os_version = System::os_version().unwrap_or_else(|| "unknown".to_string());
    let arch = std::env::consts::ARCH.to_string();
    let is_wos_arm64 = cfg!(target_os = "windows") && arch == "aarch64";

    let cpu_brand = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|s| !s.is_empty())
        // sysinfo reads the brand string from CPUID, which Arm64 lacks, so it
        // comes back empty on Windows on Snapdragon. Ask the registry instead.
        .or_else(cpu_brand_fallback)
        .unwrap_or_else(|| "Unknown Processor".to_string());

    let logical_cores = sys.cpus().len();
    let cpu_mhz = sys.cpus().first().map(|c| c.frequency()).filter(|f| *f > 0);
    let bios = |value| registry_text("HARDWARE\\DESCRIPTION\\System\\BIOS", value);
    let gb_div = 1024.0 * 1024.0 * 1024.0;
    let total_ram_gb = (sys.total_memory() as f64 / gb_div * 10.0).round() / 10.0;
    let used_ram_gb = (sys.used_memory() as f64 / gb_div * 10.0).round() / 10.0;

    let adapters = enumerate_dxcore_adapters();
    let geniex_path = find_geniex_binary();
    let geniex_detected = geniex_path.is_some();

    let runtime_dir = default_runtime_dir();
    let x64_runtime_ready = runtime_dir.join("llama-server.exe").exists();

    HardwareInfo {
        os_name,
        os_version,
        arch,
        is_wos_arm64,
        os_release: registry_text("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion", "DisplayVersion"),
        pc_model: pc_model(bios("SystemManufacturer"), bios("SystemProductName")),
        bios_version: bios("BIOSVersion"),
        cpu_brand,
        physical_cores: sys.physical_core_count(),
        logical_cores,
        cpu_mhz,
        cpu_features: cpu_features(),
        total_ram_gb,
        used_ram_gb,
        adapters,
        geniex_detected,
        geniex_path,
        x64_runtime_dir: runtime_dir.to_string_lossy().to_string(),
        x64_runtime_ready,
    }
}

/// "Dell Inc." + "Precision 7560" -> "Dell Inc. Precision 7560". Self-built PCs often carry a
/// placeholder instead.
fn pc_model(maker: Option<String>, model: Option<String>) -> Option<String> {
    let real = |s: Option<String>| {
        s.filter(|s| {
            let l = s.to_lowercase();
            !["to be filled", "system manufacturer", "system product name", "default string"].iter().any(|p| l.contains(p))
        })
    };
    match (real(maker), real(model)) {
        (Some(a), Some(b)) if b.to_lowercase().starts_with(&a.to_lowercase()) => Some(b),
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (a, b) => a.or(b),
    }
}

fn cpu_features() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    #[cfg(target_arch = "x86_64")]
    {
        use std::arch::is_x86_feature_detected as has;
        for (name, on) in [
            ("AVX", has!("avx")),
            ("AVX2", has!("avx2")),
            ("FMA", has!("fma")),
            ("F16C", has!("f16c")),
            ("AVX-VNNI", has!("avxvnni")),
            ("AVX-512", has!("avx512f")),
            ("AVX-512 VNNI", has!("avx512vnni")),
            ("AVX-512 BF16", has!("avx512bf16")),
        ] {
            if on {
                out.push(name.into());
            }
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        use std::arch::is_aarch64_feature_detected as has;
        for (name, on) in [("NEON", has!("neon")), ("DotProd", has!("dotprod")), ("I8MM", has!("i8mm")), ("SVE", has!("sve"))] {
            if on {
                out.push(name.into());
            }
        }
    }
    out
}

fn studio_root() -> PathBuf {
    // Dev/test override so experiments never touch the real %LOCALAPPDATA% install.
    if let Some(home) = std::env::var_os("GENIEX_STUDIO_HOME") {
        return PathBuf::from(home);
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local_app_data).join("GenieXStudio")
    } else {
        PathBuf::from(".geniex-studio")
    }
}

/// ASCII-only default paths (no Hangul/space issues for native runtimes).
pub fn default_models_dir() -> PathBuf {
    studio_root().join("models")
}

pub fn default_data_dir() -> PathBuf {
    studio_root()
}

pub fn default_runtime_dir() -> PathBuf {
    studio_root().join("runtimes")
}

/// Isolated Python venv that holds `qai_hub_models_cli` (never the user's global Python).
pub fn default_pyenv_dir() -> PathBuf {
    studio_root().join("pyenv")
}

/// Downloaded AI Hub bundles waiting to be imported into the GenieX cache.
pub fn default_bundles_dir() -> PathBuf {
    studio_root().join("bundles")
}

pub fn find_geniex_binary() -> Option<String> {
    if let Some(p) = find_binary_in_path("geniex.exe").or_else(|| find_binary_in_path("geniex")) {
        return Some(p);
    }
    // Official Inno Setup default install path verified in qualcomm/GenieX
    // (cli/release/windows/geniex-cli-setup.iss): %LOCALAPPDATA%\GenieX CLI\geniex.exe
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let default_exe = PathBuf::from(local_app_data)
            .join("GenieX CLI")
            .join("geniex.exe");
        if default_exe.is_file() {
            return Some(default_exe.to_string_lossy().to_string());
        }
    }
    None
}

fn find_binary_in_path(name: &str) -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    None
}

/// DXCore hardware-type attribute for NPUs. The `windows` 0.58 bindings do not
/// export it; the value comes from the Windows SDK `dxcore_interface.h`.
/// Windows exposes an NPU under this attribute, usually without D3D12 core
/// compute, so a compute-attribute query alone never lists it.
#[cfg(target_os = "windows")]
const DXCORE_HARDWARE_TYPE_ATTRIBUTE_NPU: windows::core::GUID =
    windows::core::GUID::from_u128(0xd46140c4_add7_451b_9e56_06fe8c3b58ed);

/// DXCore `InstanceLuid` bytes (a LUID: `LowPart` u32 then `HighPart` i32, little-endian)
/// -> `0x00000000_0x00011CAA`, matching the `luid_` part of `GPU Engine` counter instances.
pub fn format_luid(bytes: &[u8]) -> Option<String> {
    let b = bytes.get(..8)?;
    let low = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
    let high = u32::from_le_bytes([b[4], b[5], b[6], b[7]]);
    Some(format!("0x{high:08X}_0x{low:08X}"))
}

/// DXCore `DriverVersion` bytes: four 16-bit numbers in one little-endian u64.
fn format_driver_version(bytes: &[u8]) -> Option<String> {
    let v = u64::from_le_bytes(bytes.get(..8)?.try_into().ok()?);
    (v != 0).then(|| format!("{}.{}.{}.{}", v >> 48, (v >> 32) & 0xFFFF, (v >> 16) & 0xFFFF, v & 0xFFFF))
}

/// LUIDs of the hardware NPU adapters. Windows on Snapdragon has no `NPU Engine` counter
/// set; it reports the Hexagon NPU's engines under `GPU Engine` with this LUID.
pub fn npu_luids(adapters: &[DxCoreAdapterInfo]) -> Vec<String> {
    adapters
        .iter()
        .filter(|a| a.is_hardware && a.kind.contains("NPU"))
        .filter_map(|a| a.luid.clone())
        .collect()
}

/// Label shown in the Inspector. The frontend colours any kind that contains "NPU".
fn classify_adapter_kind(
    is_hardware: bool,
    is_npu: bool,
    supports_compute: bool,
    supports_graphics: bool,
    integrated: Option<bool>,
    discrete: bool,
) -> &'static str {
    if !is_hardware {
        "Software"
    } else if is_npu || (supports_compute && !supports_graphics) {
        "NPU / Compute"
    } else if discrete {
        "dGPU"
    } else if integrated == Some(true) {
        "iGPU"
    } else {
        "GPU"
    }
}

/// The GPU of Snapdragon processors. It garbles the replies of the x64 engine, so models are
/// never sent to it, whatever its driver reports.
pub fn is_adreno(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("adreno") || n.contains("qualcomm")
}

/// Whether the user may pick this adapter as "integrated GPU". Only when Windows says it is one.
fn is_integrated_gpu(name: &str, is_hardware: bool, supports_graphics: bool, integrated: Option<bool>) -> bool {
    is_hardware && supports_graphics && integrated == Some(true) && !is_adreno(name)
}

/// Whether models may be offloaded to this adapter. Windows says whether a GPU is built into
/// the processor (DXCore `IsIntegrated`); the product name is only used when it does not.
pub fn is_discrete_gpu(name: &str, is_hardware: bool, supports_graphics: bool, integrated: Option<bool>) -> bool {
    let n = name.to_lowercase().replace("(tm)", "").replace("(r)", "");
    // The software renderer also reports "not integrated".
    if !is_hardware || !supports_graphics || is_adreno(name) {
        return false;
    }
    match integrated {
        Some(integrated) => !integrated,
        None => ["nvidia", "geforce", "rtx", "radeon rx", "radeon pro", "arc a", "arc b", "arc pro a", "arc pro b"]
            .iter()
            .any(|k| n.contains(k)),
    }
}

#[cfg(target_os = "windows")]
unsafe fn adapter_property_bytes(
    adapter: &windows::Win32::Graphics::DXCore::IDXCoreAdapter,
    property: windows::Win32::Graphics::DXCore::DXCoreAdapterProperty,
) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    if !adapter.IsPropertySupported(property) {
        return None;
    }
    let sz = adapter.GetPropertySize(property).ok()?;
    if sz == 0 {
        return None;
    }
    let mut buf = vec![0u8; sz];
    adapter
        .GetProperty(property, buf.len(), buf.as_mut_ptr() as *mut c_void)
        .ok()?;
    Some(buf)
}

#[cfg(target_os = "windows")]
unsafe fn collect_dxcore_adapters(
    factory: &windows::Win32::Graphics::DXCore::IDXCoreAdapterFactory,
    attributes: &[windows::core::GUID],
    out: &mut Vec<DxCoreAdapterInfo>,
    seen_luids: &mut Vec<Vec<u8>>,
) {
    use windows::Win32::Graphics::DXCore::{
        DedicatedAdapterMemory, DriverDescription, DriverVersion, IDXCoreAdapter, IDXCoreAdapterList, InstanceLuid,
        IsHardware, IsIntegrated,
        DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE, DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS,
    };

    let Ok(list) = factory.CreateAdapterList::<IDXCoreAdapterList>(attributes) else {
        return;
    };

    for i in 0..list.GetAdapterCount() {
        let Ok(adapter) = list.GetAdapter::<IDXCoreAdapter>(i) else {
            continue;
        };

        // The same adapter can answer more than one query; list it once.
        let luid_bytes = adapter_property_bytes(&adapter, InstanceLuid);
        if let Some(luid) = &luid_bytes {
            if seen_luids.contains(luid) {
                continue;
            }
            seen_luids.push(luid.clone());
        }
        let luid = luid_bytes.as_deref().and_then(format_luid);

        let supports_compute =
            adapter.IsAttributeSupported(&DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE);
        let supports_graphics =
            adapter.IsAttributeSupported(&DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS);
        let is_npu = adapter.IsAttributeSupported(&DXCORE_HARDWARE_TYPE_ATTRIBUTE_NPU);

        let is_hardware = adapter_property_bytes(&adapter, IsHardware)
            .and_then(|b| b.first().copied())
            .map(|b| b != 0)
            .unwrap_or(true);

        let name = adapter_property_bytes(&adapter, DriverDescription)
            .map(|b| {
                String::from_utf8_lossy(&b)
                    .trim_end_matches('\0')
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("Compute Adapter #{}", out.len()));

        let integrated = adapter_property_bytes(&adapter, IsIntegrated)
            .and_then(|b| b.first().copied())
            .map(|b| b != 0);
        let discrete = !is_npu && is_discrete_gpu(&name, is_hardware, supports_graphics, integrated);
        let integrated_gpu = !is_npu && is_integrated_gpu(&name, is_hardware, supports_graphics, integrated);
        let dedicated_mb = adapter_property_bytes(&adapter, DedicatedAdapterMemory)
            .and_then(|b| b.get(..8).and_then(|b| b.try_into().ok()).map(u64::from_le_bytes))
            .map(|bytes| bytes / 1_048_576);

        out.push(DxCoreAdapterInfo {
            name,
            kind: classify_adapter_kind(
                is_hardware,
                is_npu,
                supports_compute,
                supports_graphics,
                integrated,
                discrete,
            )
            .to_string(),
            is_hardware,
            supports_compute,
            supports_graphics,
            is_discrete_gpu: discrete,
            is_integrated_gpu: integrated_gpu,
            dedicated_mb,
            luid,
            driver_version: adapter_property_bytes(&adapter, DriverVersion).as_deref().and_then(format_driver_version),
        });
    }
}

#[cfg(target_os = "windows")]
pub fn enumerate_dxcore_adapters() -> Vec<DxCoreAdapterInfo> {
    use windows::Win32::Graphics::DXCore::{
        DXCoreCreateAdapterFactory, IDXCoreAdapterFactory,
        DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE,
    };

    let mut out = Vec::new();
    let mut seen_luids = Vec::new();
    unsafe {
        let Ok(factory) = DXCoreCreateAdapterFactory::<IDXCoreAdapterFactory>() else {
            return out;
        };
        // Pass 1: D3D12 compute-capable adapters (GPUs and the software renderer).
        collect_dxcore_adapters(
            &factory,
            &[DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE],
            &mut out,
            &mut seen_luids,
        );
        // Pass 2: NPUs (Hexagon on Snapdragon), which pass 1 does not return.
        collect_dxcore_adapters(
            &factory,
            &[DXCORE_HARDWARE_TYPE_ATTRIBUTE_NPU],
            &mut out,
            &mut seen_luids,
        );
    }
    out
}

/// A text value under `HKEY_LOCAL_MACHINE`.
#[cfg(target_os = "windows")]
fn registry_text(key: &str, value: &str) -> Option<String> {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

    let mut buf = [0u16; 256];
    let mut len = (buf.len() * 2) as u32;
    let rc = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(key),
            &HSTRING::from(value),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut len),
        )
    };
    if rc.0 != 0 {
        return None;
    }
    let units = (len as usize / 2).min(buf.len());
    let s = String::from_utf16_lossy(&buf[..units]);
    let s = s.trim_end_matches('\0').trim().to_string();
    (!s.is_empty()).then_some(s)
}

#[cfg(not(target_os = "windows"))]
fn registry_text(_key: &str, _value: &str) -> Option<String> {
    None
}

/// CPU model name from the registry (works on Arm64, unlike sysinfo's CPUID read).
fn cpu_brand_fallback() -> Option<String> {
    registry_text("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0", "ProcessorNameString")
}

#[cfg(not(target_os = "windows"))]
pub fn enumerate_dxcore_adapters() -> Vec<DxCoreAdapterInfo> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn npu_hardware_type_is_labelled_npu_even_without_compute_attribute() {
        assert_eq!(classify_adapter_kind(true, true, false, false, None, false), "NPU / Compute");
    }

    #[test]
    fn driver_version_and_pc_model_read_as_people_know_them() {
        let v = (31u64 << 48) | (101 << 16) | 4502;
        assert_eq!(format_driver_version(&v.to_le_bytes()).as_deref(), Some("31.0.101.4502"));
        assert_eq!(format_driver_version(&[0; 8]), None);
        assert_eq!(format_driver_version(&[1, 2]), None);

        let s = |x: &str| Some(x.to_string());
        assert_eq!(pc_model(s("Dell Inc."), s("Precision 7560")), s("Dell Inc. Precision 7560"));
        assert_eq!(pc_model(s("HP"), s("HP Z2 Tower")), s("HP Z2 Tower"));
        assert_eq!(pc_model(s("To Be Filled By O.E.M."), s("System Product Name")), None);
    }

    #[test]
    fn compute_only_adapter_is_still_labelled_npu() {
        assert_eq!(classify_adapter_kind(true, false, true, false, None, false), "NPU / Compute");
    }

    #[test]
    fn gpu_and_software_adapters_keep_their_labels() {
        assert_eq!(classify_adapter_kind(true, false, true, true, None, false), "GPU");
        assert_eq!(classify_adapter_kind(true, false, true, true, Some(true), false), "iGPU");
        assert_eq!(classify_adapter_kind(true, false, true, true, Some(false), true), "dGPU");
        assert_eq!(classify_adapter_kind(false, false, true, true, Some(false), false), "Software");
        // A software adapter is never an NPU, whatever else it reports.
        assert_eq!(classify_adapter_kind(false, true, true, false, None, false), "Software");
    }

    #[test]
    fn windows_decides_whether_a_gpu_is_discrete() {
        let gpu = |name: &str, integrated| is_discrete_gpu(name, true, true, integrated);
        assert!(gpu("Radeon VII", Some(false)));
        assert!(gpu("Intel(R) Arc(TM) A770 Graphics", Some(false)));
        assert!(!gpu("Intel(R) UHD Graphics", Some(true)));
        // The name looks like a graphics card, but Windows knows better.
        assert!(!gpu("AMD Radeon Pro Graphics", Some(true)));
        // The software renderer reports "not integrated" too.
        assert!(!is_discrete_gpu("Microsoft Basic Render Driver", false, true, Some(false)));
        assert!(!gpu("Qualcomm(R) Adreno(TM) X1-85 GPU", Some(false)));
    }

    #[test]
    fn an_integrated_gpu_is_offered_unless_it_is_adreno() {
        let gpu = |name: &str, integrated| is_integrated_gpu(name, true, true, integrated);
        assert!(gpu("Intel(R) UHD Graphics", Some(true)) && gpu("AMD Radeon(TM) Graphics", Some(true)));
        assert!(!gpu("NVIDIA GeForce RTX 3060", Some(false)) && !gpu("Intel(R) UHD Graphics", None));
        assert!(!gpu("Qualcomm(R) Adreno(TM) X1-85 GPU", Some(true)));
        assert!(!is_integrated_gpu("Microsoft Basic Render Driver", false, true, Some(true)));
    }

    #[test]
    fn the_name_decides_when_windows_does_not_say() {
        let gpu = |name: &str| is_discrete_gpu(name, true, true, None);
        assert!(gpu("NVIDIA RTX A2000 Laptop GPU") && gpu("AMD Radeon RX 7800 XT"));
        assert!(gpu("Intel(R) Arc(TM) A770 Graphics") && gpu("Intel(R) Arc(TM) B580 Graphics"));
        assert!(!gpu("Intel(R) Arc(TM) Graphics") && !gpu("Intel(R) UHD Graphics") && !gpu("AMD Radeon(TM) Graphics"));
    }

    #[test]
    fn luid_is_formatted_like_gpu_engine_counter_instances() {
        // LowPart 0x00011CAA, HighPart 0 (little-endian), as DXCore returns it.
        let bytes = [0xAA, 0x1C, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00];
        assert_eq!(format_luid(&bytes).as_deref(), Some("0x00000000_0x00011CAA"));
        let high = [0x01, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00];
        assert_eq!(format_luid(&high).as_deref(), Some("0x00000002_0x00000001"));
        assert_eq!(format_luid(&[1, 2, 3]), None);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn cpu_brand_fallback_reads_a_name_from_the_registry() {
        let name = cpu_brand_fallback().expect("registry has ProcessorNameString");
        assert!(!name.is_empty() && !name.contains('\0'));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn dxcore_enumeration_lists_each_adapter_once() {
        let adapters = enumerate_dxcore_adapters();
        let mut seen = std::collections::HashSet::new();
        for a in &adapters {
            eprintln!("{a:?}");
            assert!(seen.insert((a.name.clone(), a.kind.clone())), "duplicate: {}", a.name);
            assert!(a.is_hardware || !a.is_discrete_gpu, "software renderer: {}", a.name);
        }
    }
}
