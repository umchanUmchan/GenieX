//! Live telemetry for the HUD: engine process memory, the engines' own Prometheus
//! counters (`geniex serve --metrics`, `llama-server --metrics`), `GET /status`, and
//! Windows performance counters for GPU/NPU utilisation. Every source degrades on its
//! own: a missing one is reported as unavailable with a reason, never as an error.

pub mod memory;
pub mod pdh;

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

// ---- Prometheus text -----------------------------------------------------------

/// `geniex:prompt_tokens_total 12` / `llamacpp:prompt_tokens_total 12` -> `prompt_tokens_total -> 12`.
pub fn parse_prometheus(text: &str) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name, value)) = line.rsplit_once(' ') else { continue };
        let name = name.split('{').next().unwrap_or(name);
        let key = name.rsplit_once(':').map(|(_, k)| k).unwrap_or(name);
        if let Ok(v) = value.trim().parse::<f64>() {
            out.insert(key.to_string(), v);
        }
    }
    out
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct EngineCounters {
    pub prompt_tokens: f64,
    pub prompt_seconds: f64,
    pub predicted_tokens: f64,
    pub predicted_seconds: f64,
    pub requests_processing: f64,
    pub kv_cache_ratio: Option<f64>,
}

pub fn engine_counters(map: &HashMap<String, f64>) -> EngineCounters {
    let g = |k: &str| map.get(k).copied().unwrap_or(0.0);
    EngineCounters {
        prompt_tokens: g("prompt_tokens_total"),
        prompt_seconds: g("prompt_seconds_total"),
        predicted_tokens: g("tokens_predicted_total"),
        predicted_seconds: g("tokens_predicted_seconds_total"),
        requests_processing: g("requests_processing"),
        kv_cache_ratio: map.get("kv_cache_usage_ratio").copied(),
    }
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Throughput {
    /// Tokens/s over the interval since the previous sample; `None` while idle.
    pub prefill_tps: Option<f64>,
    pub decode_tps: Option<f64>,
    /// Lifetime averages of this engine process.
    pub avg_prefill_tps: Option<f64>,
    pub avg_decode_tps: Option<f64>,
}

fn rate(tokens: f64, seconds: f64) -> Option<f64> {
    (seconds > 1e-6 && tokens > 0.0).then(|| tokens / seconds)
}

/// Throughput from two cumulative counter snapshots. A counter reset (engine restart)
/// makes the deltas negative; those intervals report nothing instead of nonsense.
pub fn throughput(prev: Option<&EngineCounters>, now: &EngineCounters) -> Throughput {
    let (mut p, mut d) = (None, None);
    if let Some(prev) = prev {
        if now.prompt_tokens >= prev.prompt_tokens && now.prompt_seconds >= prev.prompt_seconds {
            p = rate(now.prompt_tokens - prev.prompt_tokens, now.prompt_seconds - prev.prompt_seconds);
        }
        if now.predicted_tokens >= prev.predicted_tokens && now.predicted_seconds >= prev.predicted_seconds {
            d = rate(now.predicted_tokens - prev.predicted_tokens, now.predicted_seconds - prev.predicted_seconds);
        }
    }
    Throughput {
        prefill_tps: p,
        decode_tps: d,
        avg_prefill_tps: rate(now.prompt_tokens, now.prompt_seconds),
        avg_decode_tps: rate(now.predicted_tokens, now.predicted_seconds),
    }
}

// ---- GET /status (geniex serve) -----------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelState {
    pub id: String,
    pub state: String,
    pub device: String,
    pub runtime: String,
    pub idle_seconds: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServeStatus {
    pub alive: bool,
    pub version: Option<String>,
    pub uptime_seconds: i64,
    pub models: Vec<ModelState>,
}

pub fn parse_status(v: &Value) -> ServeStatus {
    let s = |x: &Value| x.as_str().unwrap_or("").to_string();
    ServeStatus {
        alive: v["alive"].as_bool().unwrap_or(false),
        // "v0.14.0"; the screen adds the "v" itself.
        version: v["version"].as_str().map(|s| s.trim_start_matches('v').to_string()),
        uptime_seconds: v["uptime_seconds"].as_i64().unwrap_or(0),
        models: v["models"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|m| ModelState {
                id: s(&m["id"]),
                state: s(&m["state"]),
                device: s(&m["device"]),
                runtime: s(&m["runtime"]),
                idle_seconds: m["idle_seconds"].as_i64().unwrap_or(0),
            })
            .collect(),
    }
}

// ---- NPU work Windows cannot see ------------------------------------------------

/// A loaded model whose NPU work Windows performance counters do not see: llama.cpp on the
/// Hexagon NPU. During a GGUF run on `HTP0` (Snapdragon X Elite) the NPU's counter stayed
/// at 0% while the engine used about one CPU core; on the CPU the same run used about
/// eleven. QAIRT models on the NPU do show up (94% in the same check).
pub fn npu_invisible_model(status: &ServeStatus) -> Option<&ModelState> {
    status.models.iter().find(|m| {
        let device = m.device.to_ascii_lowercase();
        m.runtime.eq_ignore_ascii_case("llama_cpp") && (device.contains("htp") || device == "npu")
    })
}

/// While such a model is loaded, a 0% NPU reading would look like an idle NPU, so the
/// reading is reported as unavailable with the reason instead.
pub fn npu_visibility(npu: EngineUtil, status: Option<&ServeStatus>) -> EngineUtil {
    match status.and_then(npu_invisible_model) {
        Some(m) => EngineUtil {
            available: false,
            percent: 0.0,
            instances: npu.instances,
            reason: Some(format!(
                "not measurable: llama.cpp on the Hexagon NPU ({}) is not visible to Windows performance counters",
                m.device
            )),
        },
        None => npu,
    }
}

// ---- the sample the UI polls -----------------------------------------------------

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineUtil {
    pub available: bool,
    /// Busiest engine's utilisation in percent (processes sharing an engine are added up).
    pub percent: f64,
    /// Number of engines measured.
    pub instances: usize,
    /// Why it is unavailable (shown in a tooltip).
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineProcess {
    pub pid: u32,
    pub name: String,
    pub rss_mb: f64,
    /// Its share of the whole PC's CPU; `None` for its first sample.
    pub cpu_percent: Option<f64>,
}

/// One GPU or NPU: its load, and the memory Windows measured. `None` means not reported.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterUsage {
    pub name: String,
    /// As in `DxCoreAdapterInfo`: "dGPU", "iGPU", "GPU" or "NPU / Compute".
    pub kind: String,
    pub util: EngineUtil,
    /// The adapter's own memory in use by all programs, and its size.
    pub dedicated_mb: Option<f64>,
    pub dedicated_total_mb: Option<u64>,
    /// Ordinary RAM the adapter uses.
    pub shared_mb: Option<f64>,
    /// What the engine process has on this adapter, own and shared together.
    pub engine_mb: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySample {
    pub ts_ms: u64,
    pub app_rss_mb: f64,
    pub ram_used_gb: f64,
    pub ram_total_gb: f64,
    /// Whole-PC CPU use; `None` for the first sample, which has nothing to compare with.
    pub cpu_percent: Option<f64>,
    pub engine: Option<EngineProcess>,
    pub gpu: EngineUtil,
    pub npu: EngineUtil,
    pub adapters: Vec<AdapterUsage>,
    /// Memory per device from the engine's log, or in `engine_memory_note` why there is none.
    pub engine_memory: Option<memory::EngineMemory>,
    pub engine_memory_note: Option<String>,
    /// The x64 engine runs part of the model on the CPU because it did not fit on the card.
    pub gpu_split: bool,
    pub throughput: Option<Throughput>,
    pub requests_processing: Option<f64>,
    pub kv_cache_ratio: Option<f64>,
    pub status: Option<ServeStatus>,
    /// One line per source that could not be read, with the reason.
    pub notes: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const GENIEX: &str = "# HELP geniex:prompt_tokens_total Number of prompt tokens processed.\n# TYPE geniex:prompt_tokens_total counter\ngeniex:prompt_tokens_total 15\ngeniex:prompt_seconds_total 1\ngeniex:tokens_predicted_total 27\ngeniex:tokens_predicted_seconds_total 3\ngeniex:requests_processing 1\n";

    #[test]
    fn parses_both_engines_prometheus_dialects() {
        let m = parse_prometheus(GENIEX);
        assert_eq!(m["prompt_tokens_total"], 15.0);
        assert_eq!(m["requests_processing"], 1.0);
        let llama = parse_prometheus("llamacpp:tokens_predicted_total 100\nllamacpp:kv_cache_usage_ratio 0.25\nllamacpp:requests_processing{slot=\"0\"} 2\nnot a metric line\n");
        let c = engine_counters(&llama);
        assert_eq!((c.predicted_tokens, c.kv_cache_ratio, c.requests_processing), (100.0, Some(0.25), 2.0));
        assert!(parse_prometheus("").is_empty());
    }

    #[test]
    fn throughput_uses_deltas_and_survives_restarts() {
        let a = engine_counters(&parse_prometheus(GENIEX));
        let mut b = a.clone();
        b.prompt_tokens += 100.0;
        b.prompt_seconds += 0.5;
        b.predicted_tokens += 30.0;
        b.predicted_seconds += 1.0;
        let t = throughput(Some(&a), &b);
        assert_eq!(t.prefill_tps, Some(200.0));
        assert_eq!(t.decode_tps, Some(30.0));
        assert_eq!(t.avg_decode_tps, Some(57.0 / 4.0));
        // idle interval: no new tokens -> no rate, lifetime average stays
        let idle = throughput(Some(&b), &b);
        assert_eq!((idle.prefill_tps, idle.decode_tps), (None, None));
        assert!(idle.avg_prefill_tps.is_some());
        // engine restarted: counters went backwards
        let reset = throughput(Some(&b), &EngineCounters::default());
        assert_eq!((reset.prefill_tps, reset.decode_tps, reset.avg_decode_tps), (None, None, None));
        assert_eq!(throughput(None, &a).prefill_tps, None);
    }

    #[test]
    fn status_json_maps_to_the_hud_model() {
        let v = json!({"alive":true,"version":"v0.14.0","uptime_seconds":42,"keepalive_seconds":300,"models":[
            {"id":"qualcomm/Qwen3-4B","type":"llm","runtime":"qairt","device":"npu","state":"active","idle_seconds":0}]});
        let s = parse_status(&v);
        assert!(s.alive);
        assert_eq!(s.version.as_deref(), Some("0.14.0"));
        assert_eq!(s.models[0].state, "active");
        assert_eq!(s.models[0].device, "npu");
        assert_eq!(parse_status(&json!({})).models.len(), 0);
    }

    #[test]
    fn llama_cpp_on_the_npu_is_reported_as_not_measurable() {
        let status = |runtime: &str, device: &str| {
            parse_status(&json!({"alive":true,"models":[
                {"id":"m","runtime":runtime,"device":device,"state":"idle","idle_seconds":0}]}))
        };
        let reading = EngineUtil { available: true, percent: 0.0, instances: 1, reason: None };

        // as geniex v0.10.0 / v0.13.0 report a GGUF model loaded on the NPU
        let u = npu_visibility(reading.clone(), Some(&status("llama_cpp", "HTP0")));
        assert!(!u.available);
        assert!(u.reason.as_deref().unwrap().contains("HTP0"));
        assert!(!npu_visibility(reading.clone(), Some(&status("llama_cpp", "npu"))).available);

        // QAIRT on the NPU and llama.cpp elsewhere keep the counter reading
        for (runtime, device) in [("qairt", "NPU"), ("llama_cpp", "cpu"), ("llama_cpp", "gpu")] {
            let u = npu_visibility(reading.clone(), Some(&status(runtime, device)));
            assert!(u.available && u.reason.is_none(), "{runtime}/{device}");
        }
        assert!(npu_visibility(reading.clone(), None).available);
        assert!(npu_visibility(reading, Some(&parse_status(&json!({"alive":true,"models":[]})))).available);
    }
}
