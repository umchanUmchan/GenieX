//! Benchmark runners and parsers: `llama-bench` (x64 and anywhere llama.cpp runs) and
//! `geniex-bench` (Windows/Linux ARM64). Both are external programs; this module builds
//! their command lines, runs them and turns their JSON into one comparable cell format.

use crate::runtime::proc::run_capture;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::time::Duration;

/// Median/min/max/mean/stdev of one metric across the measured repetitions.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Stat {
    pub median: f64,
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub stdev: f64,
}

/// One benchmarked (model, backend) combination.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BenchCell {
    pub cell_id: String,
    /// `llama-bench` or `geniex-bench`.
    pub tool: String,
    pub plugin: String,
    pub device: String,
    pub model: String,
    pub ttft_ms: Option<Stat>,
    pub prefill_tps: Option<Stat>,
    pub decode_tps: Option<Stat>,
    pub n_prompt: Option<u32>,
    pub n_gen: Option<u32>,
    pub repetitions: Option<u32>,
    pub schema_version: Option<String>,
}

fn f(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

fn stat_from_agg(v: &Value) -> Option<Stat> {
    Some(Stat {
        median: f(v, "median")?,
        min: f(v, "min").unwrap_or_default(),
        max: f(v, "max").unwrap_or_default(),
        mean: f(v, "mean").unwrap_or_default(),
        stdev: f(v, "stdev").unwrap_or_default(),
    })
}

/// The model a geniex-bench report measured: its model-manager id, else the GGUF file name or
/// the bundle folder name from `model_path` (not the whole path, which would put the user's
/// folders in reports). For a QAIRT bundle, v0.14.0 reports `<bundle>/tokenizer.json`.
fn geniex_bench_model(v: &Value) -> String {
    let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    if let Some(id) = text("model_id").or_else(|| text("model")) {
        return id.to_string();
    }
    let parts: Vec<&str> = text("model_path")
        .map(|p| p.split(['\\', '/']).filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    let inside_bundle = |name: &str| {
        let lower = name.to_ascii_lowercase();
        lower.ends_with(".json") || lower.ends_with(".bin")
    };
    match parts.as_slice() {
        [.., folder, file] if inside_bundle(file) => folder.to_string(),
        [.., last] => last.to_string(),
        [] => String::new(),
    }
}

/// A `geniex-bench --output-json` report (`schema_version` "7"). The run settings live in
/// `params` (geniex-bench v0.14.0); top-level copies are read as a fallback.
pub fn parse_geniex_bench(json: &str) -> Result<BenchCell, String> {
    let v: Value = serde_json::from_str(json).map_err(|e| format!("geniex-bench JSON is invalid: {e}"))?;
    let agg = v.get("agg").ok_or("geniex-bench JSON has no \"agg\" section")?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let param = |k: &str| {
        v.pointer(&format!("/params/{k}"))
            .or_else(|| v.get(k))
            .and_then(Value::as_u64)
            .map(|n| n as u32)
    };
    Ok(BenchCell {
        cell_id: s("cell_id"),
        tool: "geniex-bench".into(),
        plugin: s("plugin"),
        device: s("device"),
        model: geniex_bench_model(&v),
        ttft_ms: agg.get("ttft_ms").and_then(stat_from_agg),
        prefill_tps: agg.get("prefill_tps").and_then(stat_from_agg),
        decode_tps: agg.get("decode_tps").and_then(stat_from_agg),
        n_prompt: param("n_prompt"),
        n_gen: param("n_gen"),
        repetitions: param("repetitions"),
        schema_version: v.get("schema_version").and_then(Value::as_str).map(str::to_string),
    })
}

fn stat_from_samples(samples: &[f64], avg: f64, stddev: f64) -> Stat {
    if samples.is_empty() {
        return Stat { median: avg, min: avg, max: avg, mean: avg, stdev: stddev };
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = sorted.len();
    let median = if n % 2 == 1 { sorted[n / 2] } else { (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0 };
    Stat { median, min: sorted[0], max: sorted[n - 1], mean: avg, stdev: stddev }
}

/// `llama-bench -o json`: a prompt-processing row (`n_gen` 0) and a generation row
/// (`n_prompt` 0) per model, each with `avg_ts`, `stddev_ts` and `samples_ts` in tokens/s.
pub fn parse_llama_bench(json: &str) -> Result<Vec<BenchCell>, String> {
    let v: Value = serde_json::from_str(json).map_err(|e| format!("llama-bench JSON is invalid: {e}"))?;
    let rows = v.as_array().ok_or("llama-bench JSON is not an array")?;
    let mut cells: Vec<BenchCell> = Vec::new();
    for row in rows {
        let model = row
            .get("model_filename")
            .and_then(Value::as_str)
            .map(|p| p.rsplit(['/', '\\']).next().unwrap_or(p).to_string())
            .unwrap_or_default();
        let ngl = row.get("n_gpu_layers").and_then(Value::as_i64).unwrap_or(0);
        let device = if ngl == 0 { "cpu".to_string() } else { "gpu".to_string() };
        let (Some(avg), n_prompt, n_gen) = (
            f(row, "avg_ts"),
            row.get("n_prompt").and_then(Value::as_u64).unwrap_or(0) as u32,
            row.get("n_gen").and_then(Value::as_u64).unwrap_or(0) as u32,
        ) else {
            continue;
        };
        let samples: Vec<f64> = row
            .get("samples_ts")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        let stat = stat_from_samples(&samples, avg, f(row, "stddev_ts").unwrap_or(0.0));
        let key = format!("{model}|{device}");
        let idx = cells.iter().position(|c| format!("{}|{}", c.model, c.device) == key).unwrap_or_else(|| {
            cells.push(BenchCell {
                cell_id: format!("{}-llama_cpp-{device}", model.trim_end_matches(".gguf")),
                tool: "llama-bench".into(),
                plugin: "llama_cpp".into(),
                device: device.clone(),
                model: model.clone(),
                repetitions: (!samples.is_empty()).then_some(samples.len() as u32),
                ..Default::default()
            });
            cells.len() - 1
        });
        if n_gen == 0 && n_prompt > 0 {
            cells[idx].prefill_tps = Some(stat);
            cells[idx].n_prompt = Some(n_prompt);
        } else if n_gen > 0 && n_prompt == 0 {
            cells[idx].decode_tps = Some(stat);
            cells[idx].n_gen = Some(n_gen);
        }
    }
    if cells.is_empty() {
        return Err("llama-bench reported no results".into());
    }
    Ok(cells)
}

// ---- command lines ----------------------------------------------------------------

pub fn llama_bench_args(model: &Path, n_prompt: u32, n_gen: u32, reps: u32, ngl: i32, gpus: &[String]) -> Result<Vec<String>, String> {
    if !(1..=32768).contains(&n_prompt) || !(1..=8192).contains(&n_gen) || !(1..=20).contains(&reps) {
        return Err("prompt tokens must be 1-32768, generated tokens 1-8192 and repetitions 1-20".into());
    }
    let mut args: Vec<String> = vec![
        "-m".into(),
        model.to_string_lossy().to_string(),
        "-p".into(),
        n_prompt.to_string(),
        "-n".into(),
        n_gen.to_string(),
        "-r".into(),
        reps.to_string(),
        "-ngl".into(),
        ngl.to_string(),
        "-o".into(),
        "json".into(),
    ];
    if ngl == 0 {
        // Without this a Vulkan build still runs the prompt on the GPU, in a row labelled "cpu".
        args.extend(["-dev".into(), "none".into()]);
    } else if !gpus.is_empty() {
        // "/" uses the GPUs together; "," would measure them one by one.
        args.extend(["-dev".into(), gpus.join("/")]);
    }
    Ok(args)
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MatrixRow {
    pub cell_id: String,
    pub plugin: String,
    pub device: String,
    pub model: String,
}

fn clean_field(s: &str, what: &str) -> Result<(), String> {
    if s.is_empty() || s.chars().any(|c| c == '\t' || c == '\n' || c == '\r') || s.starts_with('-') {
        return Err(format!("invalid {what}: \"{s}\""));
    }
    Ok(())
}

/// `--matrix-file` TSV: `cell_id<TAB>plugin<TAB>device<TAB>model_path_or_id` per line.
pub fn matrix_tsv(rows: &[MatrixRow]) -> Result<String, String> {
    if rows.is_empty() {
        return Err("the matrix is empty".into());
    }
    let mut out = String::new();
    for r in rows {
        clean_field(&r.cell_id, "cell id")?;
        if !r.cell_id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
            return Err(format!("cell id \"{}\" may only use letters, digits, - _ .", r.cell_id));
        }
        if !["llama_cpp", "qairt"].contains(&r.plugin.as_str()) {
            return Err(format!("unknown plugin \"{}\"", r.plugin));
        }
        if !["cpu", "gpu", "npu", "hybrid"].contains(&r.device.as_str()) {
            return Err(format!("unknown device \"{}\"", r.device));
        }
        clean_field(&r.model, "model")?;
        out.push_str(&format!("{}\t{}\t{}\t{}\n", r.cell_id, r.plugin, r.device, r.model));
    }
    Ok(out)
}

pub fn geniex_bench_matrix_args(matrix: &Path, out_dir: &Path, extra: &[String]) -> Vec<String> {
    let mut a = vec![
        "--matrix-file".to_string(),
        matrix.to_string_lossy().to_string(),
        "--output-json-dir".to_string(),
        out_dir.to_string_lossy().to_string(),
    ];
    a.extend(extra.iter().cloned());
    a
}

/// Extracts `zip_path` into `dest` keeping its folder layout (plugins live next to the exe).
/// Entries that would escape `dest` are skipped.
pub fn extract_all(zip_path: &Path, dest: &Path) -> Result<usize, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("cannot open ZIP: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("not a valid ZIP: {e}"))?;
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let mut n = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name() else { continue };
        let target = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = std::fs::File::create(&target).map_err(|e| format!("cannot write {}: {e}", target.display()))?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        n += 1;
    }
    Ok(n)
}

/// First file called `name` (case-insensitive) under `dir`, up to four levels deep.
pub fn find_exe(dir: &Path, name: &str) -> Option<std::path::PathBuf> {
    fn walk(dir: &Path, name: &str, depth: u8) -> Option<std::path::PathBuf> {
        let mut subdirs = Vec::new();
        for e in std::fs::read_dir(dir).ok()?.flatten() {
            let p = e.path();
            if p.is_dir() {
                subdirs.push(p);
            } else if p.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case(name)).unwrap_or(false) {
                return Some(p);
            }
        }
        if depth == 0 {
            return None;
        }
        subdirs.into_iter().find_map(|d| walk(&d, name, depth - 1))
    }
    walk(dir, name, 4)
}

pub async fn run_llama_bench(exe: &Path, args: &[String]) -> Result<Vec<BenchCell>, String> {
    if !exe.is_file() {
        return Err("llama-bench.exe was not found next to llama-server. Reinstall the runtime from Runtime Setup (the llama.cpp release ZIP includes it).".into());
    }
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(args);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    let (code, stdout, stderr) = run_capture(cmd, Duration::from_secs(30 * 60)).await?;
    if code != 0 {
        let tail = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output");
        return Err(format!("llama-bench failed (exit {code}): {tail}"));
    }
    parse_llama_bench(&stdout)
}

/// Runs `geniex-bench --matrix-file` and reads every JSON file it wrote into `out_dir`.
pub async fn run_geniex_bench(exe: &Path, matrix: &Path, out_dir: &Path, extra: &[String]) -> Result<Vec<BenchCell>, String> {
    if !exe.is_file() {
        return Err("geniex-bench is not installed. It is a Windows ARM64 / Linux ARM64 binary: download it in the Bench tab on a Snapdragon device.".into());
    }
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(geniex_bench_matrix_args(matrix, out_dir, extra));
    let (code, _stdout, stderr) = run_capture(cmd, Duration::from_secs(2 * 60 * 60)).await?;
    if code != 0 {
        let tail = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output");
        return Err(format!("geniex-bench failed (exit {code}): {tail}"));
    }
    let mut cells = Vec::new();
    for entry in std::fs::read_dir(out_dir).map_err(|e| e.to_string())?.flatten() {
        if entry.path().extension().map(|e| e == "json").unwrap_or(false) {
            let text = std::fs::read_to_string(entry.path()).map_err(|e| e.to_string())?;
            cells.push(parse_geniex_bench(&text)?);
        }
    }
    cells.sort_by(|a, b| a.cell_id.cmp(&b.cell_id));
    if cells.is_empty() {
        return Err("geniex-bench wrote no JSON reports".into());
    }
    Ok(cells)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GENIEX_JSON: &str = r#"{"schema_version":"7","cell_id":"Qwen3-1.7B-llama_cpp-hybrid","plugin":"llama_cpp","device":"hybrid",
      "agg":{"ttft_ms":{"median":198.4,"min":191.2,"max":204.1,"mean":197.9,"stdev":5.1},
             "prefill_tps":{"median":91.5,"min":89.3,"max":94.2,"mean":91.1,"stdev":2.0},
             "decode_tps":{"median":27.4,"min":26.8,"max":28.1,"mean":27.3,"stdev":0.5}}}"#;

    /// A real geniex-bench v0.14.0 report (Snapdragon X Elite, one `runs` entry kept, path shortened).
    const GENIEX_JSON_V014: &str = r#"{
    "schema_version": "7", "cell_id": "tiny", "plugin": "llama_cpp", "device": "npu", "device_id": "HTP0",
    "model_path": "C:\\models\\unsloth\\Qwen3-0.6B-GGUF\\Qwen3-0.6B-Q4_0.gguf",
    "model_id": null, "model_size_bytes": 382156480, "geniex_version": "v0.13.0", "qairt_version": null, "llama_cpp_version": "56354d9",
    "params": {"warmup": 1, "repetitions": 2, "n_prompt": 32, "n_gen": 8, "temperature": 0.000000, "top_p": 0.000000, "seed": 42, "n_ctx": 0, "n_threads": 0, "n_ubatch": 0, "n_gpu_layers": -1},
    "runs": [{"run_idx": 0, "ttft_us": 26959, "media_us": 0, "prompt_time_us": 26811, "decode_time_us": 78283, "prompt_tokens": 32, "gen_tokens": 8, "prefill_tps": 1193.539965, "decode_tps": 102.193324, "stop_reason": "length"}],
    "agg": {
      "ttft_ms":     {"median": 27.041500, "min": 26.959000, "max": 27.124000, "mean": 27.041500, "stdev": 0.116673},
      "prefill_tps": {"median": 1189.582135, "min": 1185.624305, "max": 1193.539965, "mean": 1189.582135, "stdev": 5.597217},
      "decode_tps":  {"median": 102.252136, "min": 102.193324, "max": 102.310949, "mean": 102.252136, "stdev": 0.083173},
      "gen_tokens":  {"median": 8.000000}, "prompt_tokens":{"median": 32.000000}, "media_ms":{"median": 0.000000}
    }
}"#;

    #[test]
    fn reads_model_and_run_settings_from_a_real_v0_14_report() {
        let c = parse_geniex_bench(GENIEX_JSON_V014).unwrap();
        assert_eq!(c.model, "Qwen3-0.6B-Q4_0.gguf");
        assert_eq!((c.n_prompt, c.n_gen, c.repetitions), (Some(32), Some(8), Some(2)));
        assert_eq!(c.decode_tps.as_ref().unwrap().median, 102.252136);

        // A model-manager id wins over the path; a bundle folder gives its folder name.
        let with_id = GENIEX_JSON_V014.replace(r#""model_id": null"#, r#""model_id": "unsloth/Qwen3-0.6B-GGUF:Q4_0""#);
        assert_eq!(parse_geniex_bench(&with_id).unwrap().model, "unsloth/Qwen3-0.6B-GGUF:Q4_0");
        let bundle = GENIEX_JSON_V014.replace(r#"unsloth\\Qwen3-0.6B-GGUF\\Qwen3-0.6B-Q4_0.gguf"#, r#"qualcomm\\Qwen3-4B-Instruct-2507\\"#);
        assert_eq!(parse_geniex_bench(&bundle).unwrap().model, "Qwen3-4B-Instruct-2507");
        // What v0.14.0 really writes for a QAIRT bundle: the bundle's tokenizer file.
        let qairt = GENIEX_JSON_V014.replace(
            r#"unsloth\\Qwen3-0.6B-GGUF\\Qwen3-0.6B-Q4_0.gguf"#,
            r#"qualcomm\\Qwen3-4B-Instruct-2507/tokenizer.json"#,
        );
        assert_eq!(parse_geniex_bench(&qairt).unwrap().model, "Qwen3-4B-Instruct-2507");
        // A dotted folder name is not mistaken for a file.
        let dotted = GENIEX_JSON_V014.replace(r#"unsloth\\Qwen3-0.6B-GGUF\\Qwen3-0.6B-Q4_0.gguf"#, r#"Qwen2.5-VL-7B"#);
        assert_eq!(parse_geniex_bench(&dotted).unwrap().model, "Qwen2.5-VL-7B");
    }

    #[test]
    fn parses_the_documented_geniex_bench_report() {
        let c = parse_geniex_bench(GENIEX_JSON).unwrap();
        assert_eq!((c.cell_id.as_str(), c.plugin.as_str(), c.device.as_str()), ("Qwen3-1.7B-llama_cpp-hybrid", "llama_cpp", "hybrid"));
        assert_eq!(c.decode_tps.as_ref().unwrap().median, 27.4);
        assert_eq!(c.ttft_ms.as_ref().unwrap().stdev, 5.1);
        assert_eq!(c.schema_version.as_deref(), Some("7"));
        assert!(parse_geniex_bench("{}").is_err());
        assert!(parse_geniex_bench("nope").is_err());
    }

    #[test]
    fn merges_llama_bench_rows_into_one_cell() {
        let json = r#"[
          {"model_filename":"C:\\models\\Qwen3-4B-Q4_0.gguf","n_gpu_layers":0,"n_prompt":512,"n_gen":0,"avg_ts":120.5,"stddev_ts":2.0,"samples_ts":[118.0,120.5,123.0]},
          {"model_filename":"C:\\models\\Qwen3-4B-Q4_0.gguf","n_gpu_layers":0,"n_prompt":0,"n_gen":128,"avg_ts":18.2,"stddev_ts":0.4,"samples_ts":[17.8,18.2,18.6,18.2]}
        ]"#;
        let cells = parse_llama_bench(json).unwrap();
        assert_eq!(cells.len(), 1);
        let c = &cells[0];
        assert_eq!((c.model.as_str(), c.device.as_str(), c.tool.as_str()), ("Qwen3-4B-Q4_0.gguf", "cpu", "llama-bench"));
        let p = c.prefill_tps.as_ref().unwrap();
        assert_eq!((p.median, p.min, p.max, p.mean), (120.5, 118.0, 123.0, 120.5));
        assert_eq!(c.decode_tps.as_ref().unwrap().median, 18.2, "even sample count: mean of the middle two");
        assert_eq!((c.n_prompt, c.n_gen), (Some(512), Some(128)));
        assert!(c.ttft_ms.is_none(), "llama-bench does not measure TTFT");
        assert!(parse_llama_bench("[]").is_err());
        assert!(parse_llama_bench("{}").is_err());
    }

    #[test]
    fn llama_bench_args_are_bounded() {
        let a = llama_bench_args(Path::new("m.gguf"), 512, 128, 3, 99, &[]).unwrap();
        assert_eq!(a.join(" "), "-m m.gguf -p 512 -n 128 -r 3 -ngl 99 -o json");
        assert!(!a.contains(&"-dev".to_string()));
        let picked = llama_bench_args(Path::new("m.gguf"), 512, 128, 3, 99, &["Vulkan0".into(), "Vulkan1".into()]).unwrap();
        assert!(picked.ends_with(&["-dev".into(), "Vulkan0/Vulkan1".into()]));
        assert!(llama_bench_args(Path::new("m.gguf"), 512, 128, 3, 0, &[]).unwrap().ends_with(&["-dev".into(), "none".into()]));
        assert!(llama_bench_args(Path::new("m"), 0, 128, 3, 0, &[]).is_err());
        assert!(llama_bench_args(Path::new("m"), 512, 128, 99, 0, &[]).is_err());
    }

    #[test]
    fn matrix_rows_are_validated_before_they_reach_a_command_line() {
        let row = |id: &str, plugin: &str, dev: &str, model: &str| MatrixRow { cell_id: id.into(), plugin: plugin.into(), device: dev.into(), model: model.into() };
        let tsv = matrix_tsv(&[row("Q3-npu", "llama_cpp", "npu", "bartowski/Qwen_Qwen3-0.6B-GGUF:Q4_0"), row("Q3-q", "qairt", "npu", "qualcomm/qwen3_4b")]).unwrap();
        assert_eq!(tsv, "Q3-npu\tllama_cpp\tnpu\tbartowski/Qwen_Qwen3-0.6B-GGUF:Q4_0\nQ3-q\tqairt\tnpu\tqualcomm/qwen3_4b\n");
        assert!(matrix_tsv(&[]).is_err());
        for bad in [row("a b", "llama_cpp", "npu", "m"), row("a", "evil", "npu", "m"), row("a", "llama_cpp", "tpu", "m"), row("a", "llama_cpp", "npu", "m\tx"), row("a", "llama_cpp", "npu", "--flag"), row("", "llama_cpp", "npu", "m")] {
            assert!(matrix_tsv(&[bad.clone()]).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn zip_extraction_keeps_layout_and_blocks_traversal() {
        use std::io::Write;
        let d = std::env::temp_dir().join(format!("gx-benchzip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let zip_path = d.join("b.zip");
        {
            let mut w = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
            let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            w.start_file("bench/bin/geniex-bench.exe", o).unwrap();
            w.write_all(b"exe").unwrap();
            w.start_file("bench/lib/plugin.dll", o).unwrap();
            w.write_all(b"dll").unwrap();
            w.start_file("../evil.txt", o).unwrap();
            w.write_all(b"x").unwrap();
            w.finish().unwrap();
        }
        let dest = d.join("out");
        assert_eq!(extract_all(&zip_path, &dest).unwrap(), 2);
        assert!(dest.join("bench/lib/plugin.dll").is_file());
        assert!(!d.join("evil.txt").exists());
        assert_eq!(find_exe(&dest, "GENIEX-BENCH.EXE").unwrap(), dest.join("bench").join("bin").join("geniex-bench.exe"));
        assert!(find_exe(&dest, "nothing.exe").is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn runs_both_tools_through_fakes() {
        let d = std::env::temp_dir().join(format!("gx-bench-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // fake llama-bench.cmd prints JSON on stdout
        let lb = d.join("llama-bench.cmd");
        std::fs::write(&lb, "@echo off\r\necho [{\"model_filename\":\"m.gguf\",\"n_gpu_layers\":99,\"n_prompt\":512,\"n_gen\":0,\"avg_ts\":300.0,\"stddev_ts\":1.0,\"samples_ts\":[299,301]},{\"model_filename\":\"m.gguf\",\"n_gpu_layers\":99,\"n_prompt\":0,\"n_gen\":128,\"avg_ts\":40.0,\"stddev_ts\":0.5,\"samples_ts\":[39.5,40.5]}]\r\n").unwrap();
        let cells = run_llama_bench(&lb, &["-m".into(), "m.gguf".into()]).await.unwrap();
        assert_eq!((cells[0].device.as_str(), cells[0].decode_tps.as_ref().unwrap().median), ("gpu", 40.0));
        std::fs::write(&lb, "@echo off\r\necho no gpu 1>&2\r\nexit /b 3\r\n").unwrap();
        assert!(run_llama_bench(&lb, &[]).await.unwrap_err().contains("exit 3"));
        assert!(run_llama_bench(&d.join("missing.exe"), &[]).await.unwrap_err().contains("not found"));

        // fake geniex-bench.cmd writes one JSON file per matrix row into the --output-json-dir
        let gb = d.join("geniex-bench.cmd");
        std::fs::write(
            &gb,
            "@echo off\r\nif not \"%1\"==\"--matrix-file\" exit /b 2\r\nif not exist %2 exit /b 4\r\nfor /f \"tokens=1,2,3 delims=\t\" %%a in (%2) do (echo {\"schema_version\":\"7\",\"cell_id\":\"%%a\",\"plugin\":\"%%b\",\"device\":\"%%c\",\"agg\":{\"decode_tps\":{\"median\":10.0}}}> %4\\%%a.json)\r\n",
        )
        .unwrap();
        let matrix = d.join("m.tsv");
        std::fs::write(&matrix, matrix_tsv(&[MatrixRow { cell_id: "a-cpu".into(), plugin: "llama_cpp".into(), device: "cpu".into(), model: "x".into() }, MatrixRow { cell_id: "b-npu".into(), plugin: "qairt".into(), device: "npu".into(), model: "y".into() }]).unwrap()).unwrap();
        let out = run_geniex_bench(&gb, &matrix, &d.join("out"), &[]).await.unwrap();
        assert_eq!(out.iter().map(|c| c.cell_id.as_str()).collect::<Vec<_>>(), ["a-cpu", "b-npu"]);
        assert_eq!(out[1].plugin, "qairt");
        let _ = std::fs::remove_dir_all(&d);
    }
}
