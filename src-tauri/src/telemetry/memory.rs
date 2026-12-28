//! Memory the engine set aside per device, read from llama.cpp's own log. `llama-server` and
//! `geniex serve` (GGUF models) print one line per buffer while a model loads:
//!
//! ```text
//! load_tensors:   CPU_Mapped model buffer size =  2375.91 MiB
//! llama_kv_cache:    Vulkan0 KV buffer size =   576.00 MiB
//! sched_reserve:    Vulkan0 compute buffer size =   301.75 MiB
//! ```
//!
//! These are allocations, not measurements: what Windows measured comes from `pdh`. Models from
//! Qualcomm AI Hub (QAIRT) print nothing of the kind.

use serde::Serialize;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    Cpu,
    Gpu,
    Npu,
}

/// The buffers of one device, in MiB.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceMemory {
    /// llama.cpp's name: `CPU`, `Vulkan0`, `HTP0`.
    pub name: String,
    pub kind: DeviceKind,
    /// Model weights.
    pub model_mb: f64,
    /// Conversation memory (KV cache and recurrent state).
    pub context_mb: f64,
    /// Working memory of the calculation, and the output buffers.
    pub compute_mb: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineMemory {
    pub devices: Vec<DeviceMemory>,
    /// Layers llama.cpp gave to a GPU or NPU, and how many the model has.
    pub layers_offloaded: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Part {
    Model,
    Context,
    Compute,
}

#[derive(Debug, Clone, PartialEq)]
struct Buffer {
    /// The llama.cpp function that printed the line.
    func: String,
    name: String,
    part: Part,
    mb: f64,
}

/// `HTP0-REPACK` -> (`HTP0`, NPU). Host buffers (`Vulkan_Host`, `HTP0-HOST`) are ordinary RAM.
fn device_of(buffer: &str) -> (String, DeviceKind) {
    let upper = buffer.to_ascii_uppercase();
    let cpu = ["CPU", "AMX", "BLAS"].iter().any(|p| upper.starts_with(p));
    if cpu || upper.ends_with("_HOST") || upper.ends_with("-HOST") {
        return ("CPU".into(), DeviceKind::Cpu);
    }
    if upper.starts_with("HTP") {
        return (buffer.split('-').next().unwrap_or(buffer).to_string(), DeviceKind::Npu);
    }
    (buffer.to_string(), DeviceKind::Gpu)
}

/// `... load_tensors:   CPU_Mapped model buffer size =  2375.91 MiB`
fn parse_buffer(line: &str) -> Option<Buffer> {
    let (left, right) = line.split_once(" buffer size = ")?;
    let mut right = right.split_whitespace();
    let mb: f64 = right.next()?.parse().ok()?;
    if right.next()? != "MiB" || !mb.is_finite() || mb < 0.0 {
        return None;
    }
    let words: Vec<&str> = left.split_whitespace().collect();
    // The function name is the last word that ends with ':' (a device can be called `HTP0:1`).
    let at = words.iter().rposition(|w| w.ends_with(':'))?;
    let (name, what) = words[at + 1..].split_first()?;
    let part = match what.join(" ").as_str() {
        "model" | "LoRA" => Part::Model,
        "KV" | "RS" | "rotation" => Part::Context,
        w if w.ends_with("state") => Part::Context,
        "" => return None,
        _ => Part::Compute,
    };
    Some(Buffer { func: words[at].trim_end_matches(':').to_string(), name: name.to_string(), part, mb })
}

/// `load_tensors: offloaded 29/37 layers to GPU`
fn parse_layers(line: &str) -> Option<(u32, u32)> {
    let (_, rest) = line.split_once("offloaded ")?;
    let (share, rest) = rest.split_once(' ')?;
    let (on, all) = share.split_once('/')?;
    rest.starts_with("layers to GPU").then_some(())?;
    Some((on.parse().ok()?, all.parse().ok()?))
}

#[derive(Debug, Default)]
struct Tracked {
    buffers: Vec<Buffer>,
    layers: Option<(u32, u32)>,
}

/// Collects the buffer lines of the model an engine has loaded. Clones share their state.
#[derive(Debug, Clone, Default)]
pub struct MemoryTracker(Arc<Mutex<Tracked>>);

impl MemoryTracker {
    /// Forgets everything: the engine is being started again.
    pub fn reset(&self) {
        *self.0.lock().unwrap() = Tracked::default();
    }

    pub fn feed(&self, line: &str) {
        // The next model (`geniex serve` changes models without restarting).
        if line.contains("llama_model_loader: loaded meta data with") {
            return self.reset();
        }
        if let Some(layers) = parse_layers(line) {
            self.0.lock().unwrap().layers = Some(layers);
            return;
        }
        let Some(buffer) = parse_buffer(line) else { return };
        let mut t = self.0.lock().unwrap();
        // A growing compute buffer is printed again with its new size by `memory_update`. The
        // other buffers are separate ones even when they share a name.
        if buffer.part == Part::Compute {
            let group = |f: &str| if f == "memory_update" { "sched_reserve".to_string() } else { f.to_string() };
            if let Some(old) = t
                .buffers
                .iter_mut()
                .find(|b| b.part == Part::Compute && b.name == buffer.name && group(&b.func) == group(&buffer.func))
            {
                old.mb = buffer.mb;
                return;
            }
        }
        t.buffers.push(buffer);
    }

    /// `None` while nothing has been read: an engine that prints no such lines is not using 0 MB.
    pub fn snapshot(&self) -> Option<EngineMemory> {
        let t = self.0.lock().unwrap();
        if t.buffers.is_empty() {
            return None;
        }
        let mut devices: Vec<DeviceMemory> = Vec::new();
        for b in &t.buffers {
            let (name, kind) = device_of(&b.name);
            let i = devices.iter().position(|d| d.name == name).unwrap_or_else(|| {
                devices.push(DeviceMemory { name, kind, model_mb: 0.0, context_mb: 0.0, compute_mb: 0.0 });
                devices.len() - 1
            });
            let slot = match b.part {
                Part::Model => &mut devices[i].model_mb,
                Part::Context => &mut devices[i].context_mb,
                Part::Compute => &mut devices[i].compute_mb,
            };
            *slot += b.mb;
        }
        devices.sort_by_key(|d| (d.kind as u8, d.name.clone()));
        Some(EngineMemory { devices, layers_offloaded: t.layers })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tracked(log: &str) -> EngineMemory {
        let t = MemoryTracker::default();
        log.lines().for_each(|l| t.feed(l));
        t.snapshot().expect("buffers")
    }

    fn device<'a>(m: &'a EngineMemory, name: &str) -> &'a DeviceMemory {
        m.devices.iter().find(|d| d.name == name).unwrap_or_else(|| panic!("no {name} in {m:?}"))
    }

    /// Printed by llama-server b2566 with `-ngl 3 -lv 4` for a small test model of 7 layers.
    const SPLIT: &str = r"
        0.00.350.705 I llama_model_loader: loaded meta data with 20 key-value pairs and 75 tensors from tiny.gguf (version GGUF V3 (latest))
        0.00.493.435 I load_tensors: offloaded 3/7 layers to GPU
        0.00.493.440 I load_tensors:   CPU_Mapped model buffer size =    74.19 MiB
        0.00.493.441 I load_tensors:   CPU_Mapped model buffer size =    79.21 MiB
        0.00.493.442 I load_tensors:      Vulkan0 model buffer size =     2.51 MiB
        0.00.499.775 I llama_context: constructing llama_context
        0.00.501.141 I llama_context: Vulkan_Host  output buffer size =     2.32 MiB
        0.00.508.985 I llama_kv_cache:        CPU KV buffer size =    16.00 MiB
        0.00.514.424 I llama_kv_cache:    Vulkan0 KV buffer size =     8.00 MiB
        0.00.518.023 I sched_reserve:    Vulkan0 compute buffer size =    11.62 MiB
        0.00.518.051 I sched_reserve: Vulkan_Host compute buffer size =     6.58 MiB
    ";

    #[test]
    fn a_model_split_between_gpu_and_cpu() {
        let m = tracked(SPLIT);
        assert_eq!(m.devices.len(), 2);
        assert_eq!(m.layers_offloaded, Some((3, 7)));
        let (cpu, gpu) = (device(&m, "CPU"), device(&m, "Vulkan0"));
        assert_eq!((gpu.kind, gpu.model_mb, gpu.context_mb, gpu.compute_mb), (DeviceKind::Gpu, 2.51, 8.0, 11.62));
        // CPU_Mapped twice; Vulkan_Host is RAM the GPU can read, so it belongs to the CPU row.
        assert!((cpu.model_mb - 153.40).abs() < 0.001 && (cpu.compute_mb - 8.90).abs() < 0.001, "{cpu:?}");
        assert_eq!(cpu.context_mb, 16.0);
    }

    #[test]
    fn hexagon_buffers_through_the_geniex_log() {
        let p = "Dec 28 21:59:01.300 DBG ml.go:271 [ML] [sdk/plugins/llama_cpp/src/plugin.cpp:83:ggml_to_geniex_log] ";
        let m = tracked(&format!(
            "{p}load_tensors:          CPU model buffer size =   300.00 MiB\n\
             {p}load_tensors:    HTP0-HOST model buffer size =    20.00 MiB\n\
             {p}load_tensors:         HTP0 model buffer size =  1000.00 MiB\n\
             {p}load_tensors:         HTP0 model buffer size =  1100.00 MiB\n\
             {p}llama_kv_cache:       HTP0 KV buffer size =   288.00 MiB\n\
             {p}sched_reserve:      HTP1:0 compute buffer size =     5.00 MiB\n"
        ));
        let npu = device(&m, "HTP0");
        assert_eq!((npu.kind, npu.model_mb, npu.context_mb), (DeviceKind::Npu, 2100.0, 288.0));
        assert_eq!(device(&m, "CPU").model_mb, 320.0, "the host buffer is ordinary RAM");
        assert_eq!(device(&m, "HTP1:0").compute_mb, 5.0);
        assert_eq!(m.devices.first().unwrap().kind, DeviceKind::Cpu);
    }

    #[test]
    fn a_grown_compute_buffer_replaces_its_old_size() {
        let m = tracked(
            "sched_reserve: Vulkan0 compute buffer size = 100.00 MiB\n\
             mtmd_context: Vulkan0 compute buffer size = 40.00 MiB\n\
             memory_update: Vulkan0 compute buffer size = 150.00 MiB\n",
        );
        assert_eq!(device(&m, "Vulkan0").compute_mb, 190.0);
    }

    #[test]
    fn a_new_model_starts_over_and_other_lines_do_not_count() {
        let t = MemoryTracker::default();
        t.feed("load_tensors: Vulkan0 model buffer size = 100.00 MiB");
        t.feed("load_tensors: offloaded 29/37 layers to GPU");
        assert_eq!(t.snapshot().unwrap().layers_offloaded, Some((29, 37)));
        t.feed("llama_model_loader: loaded meta data with 28 key-value pairs and 398 tensors from x.gguf (version GGUF V3 (latest))");
        for l in ["buffer size = 1 MiB", "x: buffer size = 1 MiB", "a: CPU model buffer size = -1 MiB", "a: CPU model buffer size = 3 GiB", "ready"] {
            t.feed(l);
        }
        assert_eq!(t.snapshot(), None, "nothing read is unknown, not 0 MB");
    }
}
