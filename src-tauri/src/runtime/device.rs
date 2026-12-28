//! The part of the PC the user wants models to run on.
//!
//! `Auto` keeps the engine's own choice. Every other value means "only this one": when the
//! device is missing or the model does not fit, the request fails with a `DEVICE_*` error
//! instead of quietly running somewhere else.

use crate::hardware::{self, DxCoreAdapterInfo};
use serde::Deserialize;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ComputeDevice {
    #[default]
    Auto,
    Cpu,
    Dgpu,
    Igpu,
    Npu,
}

impl ComputeDevice {
    pub fn label(self) -> &'static str {
        match self {
            Self::Auto => "automatic device",
            Self::Cpu => "CPU",
            Self::Dgpu => "graphics card (dGPU)",
            Self::Igpu => "integrated GPU (iGPU)",
            Self::Npu => "NPU",
        }
    }

    pub fn unavailable(self) -> String {
        format!("DEVICE_UNAVAILABLE: This engine cannot use the {} of this PC. Set Compute device to Automatic.", self.label())
    }
}

/// A GPU as llama.cpp names it: `Vulkan0` is the value `--device` takes.
#[derive(Debug, Clone, PartialEq)]
pub struct EngineGpu {
    pub id: String,
    pub name: String,
}

/// Reads `llama-server --list-devices`:
/// `  Vulkan0: NVIDIA GeForce RTX 3060 (12288 MiB, 11500 MiB free)`.
pub fn parse_device_list(out: &str) -> Vec<EngineGpu> {
    out.lines()
        .filter_map(|line| {
            let (id, rest) = line.trim().split_once(": ")?;
            let (name, memory) = rest.rsplit_once(" (")?;
            // GPUs are numbered. Math libraries are listed too, as `BLAS: MKL (0 MiB, 0 MiB free)`.
            (!id.contains(' ') && id.ends_with(|c: char| c.is_ascii_digit()) && memory.contains("MiB"))
                .then(|| EngineGpu { id: id.to_string(), name: name.trim().to_string() })
        })
        .collect()
}

/// Drivers spell one GPU differently for Vulkan and DirectX ("(TM)", spacing).
fn plain_name(name: &str) -> String {
    let n = name.to_lowercase().replace("(tm)", "").replace("(r)", "");
    n.chars().filter(|c| c.is_alphanumeric()).collect()
}

/// The `--device` ids that belong to `device`: every graphics card, or the integrated GPU.
/// llama.cpp numbers GPUs in its own order, so they are matched with Windows' list by name.
pub fn pick_gpus(device: ComputeDevice, listed: &[EngineGpu], adapters: &[DxCoreAdapterInfo]) -> Vec<String> {
    let is_discrete = |gpu: &EngineGpu| {
        adapters
            .iter()
            .find(|a| (a.is_discrete_gpu || a.is_integrated_gpu) && plain_name(&a.name) == plain_name(&gpu.name))
            .map(|a| a.is_discrete_gpu)
            .unwrap_or_else(|| hardware::is_discrete_gpu(&gpu.name, true, true, None))
    };
    let ids = |discrete: bool| {
        listed
            .iter()
            .filter(move |g| !hardware::is_adreno(&g.name) && is_discrete(g) == discrete)
            .map(|g| g.id.clone())
    };
    match device {
        ComputeDevice::Dgpu => ids(true).collect(),
        ComputeDevice::Igpu => ids(false).take(1).collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adapter(name: &str, discrete: bool) -> DxCoreAdapterInfo {
        DxCoreAdapterInfo {
            name: name.into(),
            kind: if discrete { "dGPU" } else { "iGPU" }.into(),
            is_hardware: true,
            supports_compute: true,
            supports_graphics: true,
            is_discrete_gpu: discrete,
            is_integrated_gpu: !discrete,
            dedicated_mb: None,
            luid: None,
            driver_version: None,
        }
    }

    const LISTED: &str = "Available devices:\r\n  \
        Vulkan0: AMD Radeon(TM) Graphics (16210 MiB, 15400 MiB free)\r\n  \
        Vulkan1: NVIDIA GeForce RTX 3060 (12288 MiB, 11500 MiB free)\r\n";

    #[test]
    fn reads_the_device_list_of_llama_server() {
        let gpus = parse_device_list(LISTED);
        assert_eq!(gpus.len(), 2);
        assert_eq!(gpus[0], EngineGpu { id: "Vulkan0".into(), name: "AMD Radeon(TM) Graphics".into() });
        assert_eq!(gpus[1].name, "NVIDIA GeForce RTX 3060");
        assert!(parse_device_list("Available devices:\n  (none)\n").is_empty());
        assert!(parse_device_list("Available devices:\n  BLAS: MKL (0 MiB, 0 MiB free)\n").is_empty());
        assert!(parse_device_list("load_backend: loaded Vulkan backend from C:\\x\\ggml-vulkan.dll\n").is_empty());
    }

    #[test]
    fn picks_the_gpu_by_kind_whatever_order_llama_cpp_uses() {
        let gpus = parse_device_list(LISTED);
        let adapters = [adapter("NVIDIA GeForce RTX 3060", true), adapter("AMD Radeon Graphics", false)];
        assert_eq!(pick_gpus(ComputeDevice::Dgpu, &gpus, &adapters), ["Vulkan1"]);
        assert_eq!(pick_gpus(ComputeDevice::Igpu, &gpus, &adapters), ["Vulkan0"]);
        assert!(pick_gpus(ComputeDevice::Cpu, &gpus, &adapters).is_empty());
    }

    #[test]
    fn windows_decides_the_kind_and_the_name_is_the_fallback() {
        let gpus = [EngineGpu { id: "Vulkan0".into(), name: "AMD Radeon Pro Graphics".into() }];
        assert_eq!(pick_gpus(ComputeDevice::Igpu, &gpus, &[adapter("AMD Radeon Pro Graphics", false)]), ["Vulkan0"]);
        assert!(pick_gpus(ComputeDevice::Dgpu, &gpus, &[adapter("AMD Radeon Pro Graphics", false)]).is_empty());
        // Windows spells it another way entirely.
        assert_eq!(pick_gpus(ComputeDevice::Dgpu, &parse_device_list(LISTED), &[]), ["Vulkan1"]);
    }

    #[test]
    fn every_graphics_card_is_used_but_never_adreno() {
        let gpu = |id: &str, name: &str| EngineGpu { id: id.into(), name: name.into() };
        let two = [gpu("Vulkan0", "NVIDIA GeForce RTX 4090"), gpu("Vulkan1", "NVIDIA GeForce RTX 3060")];
        assert_eq!(pick_gpus(ComputeDevice::Dgpu, &two, &[]), ["Vulkan0", "Vulkan1"]);
        let adreno = [gpu("Vulkan0", "Qualcomm(R) Adreno(TM) X1-85 GPU")];
        assert!(pick_gpus(ComputeDevice::Igpu, &adreno, &[]).is_empty());
    }

    #[test]
    fn a_request_without_a_device_is_automatic() {
        let read = |v: &str| serde_json::from_str::<ComputeDevice>(v);
        assert_eq!(read("\"igpu\"").unwrap(), ComputeDevice::Igpu);
        assert!(read("\"tpu\"").is_err());
        assert_eq!(ComputeDevice::default(), ComputeDevice::Auto);
    }
}
