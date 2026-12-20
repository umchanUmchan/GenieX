use serde::Serialize;
use std::path::PathBuf;
use sysinfo::System;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DxCoreAdapterInfo {
    pub name: String,
    pub kind: String, // "NPU / Compute" | "GPU" | "Software"
    pub is_hardware: bool,
    pub supports_compute: bool,
    pub supports_graphics: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub os_name: String,
    pub os_version: String,
    pub arch: String,
    pub is_wos_arm64: bool,
    pub cpu_brand: String,
    pub logical_cores: usize,
    pub total_ram_gb: f64,
    pub used_ram_gb: f64,
    pub adapters: Vec<DxCoreAdapterInfo>,
    pub geniex_detected: bool,
    pub geniex_path: Option<String>,
    pub x64_runtime_dir: String,
    pub x64_runtime_ready: bool,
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
        .unwrap_or_else(|| "Unknown Processor".to_string());

    let logical_cores = sys.cpus().len();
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
        cpu_brand,
        logical_cores,
        total_ram_gb,
        used_ram_gb,
        adapters,
        geniex_detected,
        geniex_path,
        x64_runtime_dir: runtime_dir.to_string_lossy().to_string(),
        x64_runtime_ready,
    }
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

#[cfg(target_os = "windows")]
pub fn enumerate_dxcore_adapters() -> Vec<DxCoreAdapterInfo> {
    use std::ffi::c_void;
    use windows::Win32::Graphics::DXCore::{
        DXCoreCreateAdapterFactory, DriverDescription, IDXCoreAdapter,
        IDXCoreAdapterFactory, IDXCoreAdapterList, IsHardware,
        DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE,
        DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS,
    };

    let mut out = Vec::new();
    unsafe {
        let Ok(factory) = DXCoreCreateAdapterFactory::<IDXCoreAdapterFactory>() else {
            return out;
        };

        let compute_attrs = [DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE];
        let Ok(list) = factory.CreateAdapterList::<IDXCoreAdapterList>(&compute_attrs) else {
            return out;
        };

        let count = list.GetAdapterCount();
        for i in 0..count {
            let Ok(adapter) = list.GetAdapter::<IDXCoreAdapter>(i) else {
                continue;
            };

            let supports_compute =
                adapter.IsAttributeSupported(&DXCORE_ADAPTER_ATTRIBUTE_D3D12_CORE_COMPUTE);
            let supports_graphics =
                adapter.IsAttributeSupported(&DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS);

            let mut is_hardware = true;
            if adapter.IsPropertySupported(IsHardware) {
                if let Ok(sz) = adapter.GetPropertySize(IsHardware) {
                    if sz > 0 {
                        let mut buf = vec![0u8; sz];
                        if adapter
                            .GetProperty(
                                IsHardware,
                                buf.len(),
                                buf.as_mut_ptr() as *mut c_void,
                            )
                            .is_ok()
                        {
                            is_hardware = buf[0] != 0;
                        }
                    }
                }
            }

            let mut name = format!("Compute Adapter #{i}");
            if adapter.IsPropertySupported(DriverDescription) {
                if let Ok(sz) = adapter.GetPropertySize(DriverDescription) {
                    if sz > 0 {
                        let mut buf = vec![0u8; sz];
                        if adapter
                            .GetProperty(
                                DriverDescription,
                                buf.len(),
                                buf.as_mut_ptr() as *mut c_void,
                            )
                            .is_ok()
                        {
                            let parsed = String::from_utf8_lossy(&buf)
                                .trim_end_matches('\0')
                                .trim()
                                .to_string();
                            if !parsed.is_empty() {
                                name = parsed;
                            }
                        }
                    }
                }
            }

            let kind = if !is_hardware {
                "Software"
            } else if supports_compute && !supports_graphics {
                "NPU / Compute"
            } else {
                "GPU"
            }
            .to_string();

            out.push(DxCoreAdapterInfo {
                name,
                kind,
                is_hardware,
                supports_compute,
                supports_graphics,
            });
        }
    }
    out
}

#[cfg(not(target_os = "windows"))]
pub fn enumerate_dxcore_adapters() -> Vec<DxCoreAdapterInfo> {
    Vec::new()
}
