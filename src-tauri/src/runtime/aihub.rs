//! Qualcomm AI Hub bridge.
//!
//! Live catalog, per-chipset performance and bundle downloads come from the
//! official `qai_hub_models_cli` Python package. It is installed into an isolated
//! venv (`%LOCALAPPDATA%\GenieXStudio\pyenv`) on the user's request, so the app
//! never touches the global Python. Nothing from QAIRT is redistributed: bundles
//! are fetched from Qualcomm's public asset bucket by that CLI.

use super::proc::{run_capture, run_streaming};
use crate::hardware;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::Notify;

pub const PACKAGE: &str = "qai_hub_models_cli";
pub const GENIEX_RUNTIME: &str = "geniex_qairt";
const DEFAULT_CHIPSET: &str = "qualcomm-snapdragon-x-elite";

pub fn cli_exe(pyenv: &Path) -> PathBuf {
    pyenv.join("Scripts").join("qai-hub-models.exe")
}

fn venv_python(pyenv: &Path) -> PathBuf {
    pyenv.join("Scripts").join("python.exe")
}

/// A command for Python (or one of its console scripts). The app reads the output as UTF-8,
/// while Python would otherwise use the ANSI code page for pipes.
pub fn python_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    cmd.env("PYTHONIOENCODING", "utf-8").env("PYTHONUTF8", "1");
    cmd
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    /// A compatible system Python (3.10-3.13) was found.
    pub python_found: bool,
    pub python_version: Option<String>,
    pub venv_ready: bool,
    pub cli_ready: bool,
    pub pyenv_dir: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiHubModel {
    pub id: String,
    pub display_name: String,
    pub llm: bool,
    pub vlm: bool,
    pub quantized: bool,
    pub chipsets: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PerfRow {
    pub device: String,
    pub precision: String,
    pub context_length: u64,
    pub decode_tps: Option<f64>,
    pub prefill_tps: Option<f64>,
}

// ---- validation (these values reach argv) -----------------------------------

fn slug_ok(s: &str, allow_dash: bool) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || (allow_dash && c == '-'))
}

pub fn validate_model_id(id: &str) -> Result<(), String> {
    if slug_ok(id, false) { Ok(()) } else { Err(format!("\"{id}\" is not a valid AI Hub model id")) }
}

pub fn validate_chipset(c: &str) -> Result<(), String> {
    if slug_ok(c, true) { Ok(()) } else { Err(format!("\"{c}\" is not a valid chipset")) }
}

pub fn validate_precision(p: &str) -> Result<(), String> {
    if slug_ok(p, false) { Ok(()) } else { Err(format!("\"{p}\" is not a valid precision")) }
}

/// Picks the AI Hub chipset that matches this PC's CPU brand string, if it is a Snapdragon X.
pub fn guess_chipset(cpu_brand: &str) -> Option<&'static str> {
    let b = cpu_brand.to_lowercase();
    if b.contains("x2 elite") {
        Some("qualcomm-snapdragon-x2-elite")
    } else if b.contains("x elite") || b.contains("x1e") {
        Some("qualcomm-snapdragon-x-elite")
    } else if b.contains("x plus") || b.contains("x1p") {
        Some("qualcomm-snapdragon-x-plus-8-core")
    } else {
        None
    }
}

pub fn default_chipset(cpu_brand: &str) -> String {
    guess_chipset(cpu_brand).unwrap_or(DEFAULT_CHIPSET).to_string()
}

// ---- python discovery ---------------------------------------------------------

/// `Python 3.10.11` -> (3, 10).
pub fn parse_python_version(out: &str) -> Option<(u32, u32)> {
    let v = out.trim().strip_prefix("Python ")?;
    let mut it = v.split('.');
    Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
}

pub fn python_supported(v: (u32, u32)) -> bool {
    v.0 == 3 && (10..=13).contains(&v.1)
}

/// Finds a system Python the CLI supports, preferring the Windows launcher.
pub async fn find_python() -> Option<(PathBuf, String)> {
    let candidates: [(&str, &[&str]); 4] = [
        ("py", &["-3.12", "--version"]),
        ("py", &["-3", "--version"]),
        ("python", &["--version"]),
        ("python3", &["--version"]),
    ];
    for (exe, args) in candidates {
        let mut cmd = Command::new(exe);
        cmd.args(args);
        let Ok((0, out, err)) = run_capture(cmd, Duration::from_secs(15)).await else { continue };
        let text = if out.trim().is_empty() { err } else { out };
        if let Some(v) = parse_python_version(&text) {
            if python_supported(v) {
                let launcher_args = args[..args.len() - 1].join(" ");
                let label = text.trim().to_string();
                let path = if launcher_args.is_empty() { PathBuf::from(exe) } else { PathBuf::from(format!("{exe} {launcher_args}")) };
                return Some((path, label));
            }
        }
    }
    None
}

pub async fn status(pyenv: &Path) -> BridgeStatus {
    let python = find_python().await;
    BridgeStatus {
        python_found: python.is_some(),
        python_version: python.map(|(_, v)| v),
        venv_ready: venv_python(pyenv).is_file(),
        cli_ready: cli_exe(pyenv).is_file(),
        pyenv_dir: pyenv.to_string_lossy().to_string(),
    }
}

/// An interrupted `python -m venv` leaves `python.exe` behind without pip.
async fn venv_has_pip(pyenv: &Path) -> bool {
    let mut cmd = python_command(venv_python(pyenv));
    cmd.args(["-m", "pip", "--version"]);
    matches!(run_capture(cmd, Duration::from_secs(60)).await, Ok((0, _, _)))
}

/// Creates the venv, or rebuilds one that cannot run pip.
async fn ensure_venv(
    pyenv: &Path,
    cancel: Arc<Notify>,
    on_line: &mut (impl FnMut(&str) + Send),
) -> Result<(), String> {
    if venv_has_pip(pyenv).await {
        return Ok(());
    }
    let (python, _) = find_python()
        .await
        .ok_or("Python 3.10-3.13 was not found. Install it from python.org (enable \"Add to PATH\") and retry.")?;
    let spec = python.to_string_lossy().to_string();
    let mut parts = spec.split(' ');
    let mut cmd = python_command(parts.next().unwrap_or("python"));
    cmd.args(parts).args(["-m", "venv", "--clear"]).arg(pyenv);
    let out = run_streaming(cmd, cancel, on_line).await?;
    if out.code != 0 {
        return Err(format!("creating the virtual environment failed: {}", out.tail.join(" | ")));
    }
    Ok(())
}

/// `pip install --upgrade` of one package inside the venv.
pub fn pip_install(pyenv: &Path, package: &str) -> Command {
    let mut cmd = python_command(venv_python(pyenv));
    cmd.args(["-m", "pip", "install", "--disable-pip-version-check", "--upgrade", package]);
    // PyYAML has no ready-made file for Python 3.11 on ARM64, and building its optional C part
    // needs Visual Studio. This builds it without that part; ready-made files are still preferred.
    cmd.env("PYYAML_FORCE_LIBYAML", "0");
    cmd
}

/// Creates the venv and installs `qai_hub_models_cli` from PyPI.
pub async fn setup(
    pyenv: &Path,
    cancel: Arc<Notify>,
    mut on_line: impl FnMut(&str) + Send,
) -> Result<(), String> {
    ensure_venv(pyenv, cancel.clone(), &mut on_line).await?;
    let out = run_streaming(pip_install(pyenv, PACKAGE), cancel, &mut on_line).await?;
    if out.code != 0 {
        return Err(format!("pip install {PACKAGE} failed: {}", out.tail.join(" | ")));
    }
    if !cli_exe(pyenv).is_file() {
        return Err("pip finished but qai-hub-models.exe is missing".into());
    }
    Ok(())
}

// ---- catalog / perf / fetch ----------------------------------------------------

pub fn parse_catalog(json: &str) -> Result<Vec<AiHubModel>, String> {
    let v: Value = serde_json::from_str(json).map_err(|e| format!("invalid catalog JSON: {e}"))?;
    let arr = v.as_array().ok_or("catalog JSON is not a list")?;
    let mut out: Vec<AiHubModel> = arr
        .iter()
        .filter_map(|m| {
            let id = m["id"].as_str()?.to_string();
            let tags: Vec<&str> = m["tags"].as_array()?.iter().filter_map(Value::as_str).collect();
            Some(AiHubModel {
                display_name: m["display_name"].as_str().unwrap_or(&id).to_string(),
                llm: tags.contains(&"MODEL_TAG_LLM"),
                vlm: tags.contains(&"MODEL_TAG_VLM"),
                quantized: m["is_quantized"].as_bool().unwrap_or(false),
                chipsets: m["supported_chipsets"]
                    .as_array()
                    .map(|c| c.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default(),
                id,
            })
        })
        .collect();
    out.sort_by(|a, b| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()));
    Ok(out)
}

pub fn parse_perf(json: &str) -> Result<Vec<PerfRow>, String> {
    let v: Value = serde_json::from_str(json).map_err(|e| format!("invalid perf JSON: {e}"))?;
    let mut rows = Vec::new();
    for pm in v["performance_metrics"].as_array().cloned().unwrap_or_default() {
        let device = pm["device"].as_str().unwrap_or("").to_string();
        let precision = pm["precision"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches("PRECISION_")
            .to_lowercase();
        for m in pm["llm_metrics"].as_array().cloned().unwrap_or_default() {
            let Some(ctx) = m["context_length"].as_u64() else { continue };
            rows.push(PerfRow {
                device: device.clone(),
                precision: precision.clone(),
                context_length: ctx,
                decode_tps: m["tokens_per_second"].as_f64(),
                prefill_tps: m["prefill_tokens_per_second"].as_f64(),
            });
        }
    }
    rows.sort_by_key(|r| r.context_length);
    Ok(rows)
}

/// `fetch -q` prints the extracted bundle path, but stderr warnings share the stream and may
/// follow it: take the last line that exists on disk.
pub fn parse_fetch_path(out: &str) -> Option<PathBuf> {
    out.lines().rev().map(str::trim).filter(|l| !l.is_empty()).map(PathBuf::from).find(|p| p.exists())
}

pub async fn fetch_catalog(cli: &Path, runtime: &str) -> Result<Vec<AiHubModel>, String> {
    if runtime != GENIEX_RUNTIME && runtime != "precompiled_qnn_onnx" {
        return Err(format!("unsupported runtime \"{runtime}\""));
    }
    let mut cmd = python_command(cli);
    cmd.args(["models", "--runtime", runtime, "--json"]);
    let (code, out, err) = run_capture(cmd, Duration::from_secs(120)).await?;
    if code != 0 {
        return Err(format!("qai-hub-models models failed (exit {code}): {}", err.trim()));
    }
    parse_catalog(&out)
}

pub async fn fetch_perf(cli: &Path, model: &str, chipset: &str) -> Result<Vec<PerfRow>, String> {
    validate_model_id(model)?;
    validate_chipset(chipset)?;
    let mut cmd = python_command(cli);
    cmd.args(["perf", model, "--json", "-r", GENIEX_RUNTIME, "-c", chipset]);
    let (code, out, err) = run_capture(cmd, Duration::from_secs(120)).await?;
    if code != 0 {
        return Err(format!("qai-hub-models perf failed (exit {code}): {}", err.trim()));
    }
    parse_perf(&out)
}

/// Downloads and extracts the `geniex_qairt` bundle for `model` into `out_dir`.
/// Returns the extracted directory (holds `metadata.json` plus `.bin` shards).
pub async fn fetch_bundle(
    cli: &Path,
    model: &str,
    chipset: &str,
    precision: Option<&str>,
    out_dir: &Path,
    cancel: Arc<Notify>,
    mut on_line: impl FnMut(&str) + Send,
) -> Result<PathBuf, String> {
    validate_model_id(model)?;
    validate_chipset(chipset)?;
    if let Some(p) = precision {
        validate_precision(p)?;
    }
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let mut cmd = python_command(cli);
    cmd.args(["fetch", model, "-r", GENIEX_RUNTIME, "-c", chipset]);
    if let Some(p) = precision {
        cmd.args(["-p", p]);
    }
    cmd.arg("-o").arg(out_dir).arg("-q");

    let mut lines: Vec<String> = Vec::new();
    let out = run_streaming(cmd, cancel, |l| {
        on_line(l);
        lines.push(l.to_string());
    })
    .await?;
    if out.code != 0 {
        return Err(format!("download failed (exit {}): {}", out.code, out.tail.join(" | ")));
    }
    parse_fetch_path(&lines.join("\n")).ok_or_else(|| {
        format!("the download finished but reported no path that exists: {}", out.tail.join(" | "))
    })
}

pub fn pyenv_dir() -> PathBuf {
    hardware::default_pyenv_dir()
}

pub fn bundles_dir() -> PathBuf {
    hardware::default_bundles_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    const CATALOG: &str = r#"[
      {"display_name":"Qwen3-VL-4B-Instruct","id":"qwen3_vl_4b_instruct","is_quantized":true,
       "supported_chipsets":["qualcomm-snapdragon-x-elite","qualcomm-snapdragon-x2-elite"],
       "tags":["MODEL_TAG_LLM","MODEL_TAG_VLM","MODEL_TAG_GENERATIVE_AI"]},
      {"display_name":"Llama-v3.2-3B-Instruct","id":"llama_v3_2_3b_instruct","is_quantized":true,
       "supported_chipsets":["qualcomm-snapdragon-x-elite"],"tags":["MODEL_TAG_LLM"]},
      {"no_id":true}
    ]"#;

    const PERF: &str = r#"{"model_id":"qwen3_4b","performance_metrics":[{"component":"Qwen3-4B",
      "device":"Snapdragon X Elite CRD","precision":"PRECISION_W4A16","runtime":"RUNTIME_GENIEX_QAIRT",
      "llm_metrics":[
        {"context_length":4096,"desired_compute_unit":"npu","prefill_tokens_per_second":933.7,"tokens_per_second":12.9},
        {"context_length":512,"desired_compute_unit":"npu","prefill_tokens_per_second":1356.1},
        {"context_length":1024,"tokens_per_second":19.4}]}]}"#;

    #[test]
    fn parses_catalog_sorted_and_skips_bad_rows() {
        let c = parse_catalog(CATALOG).unwrap();
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].id, "llama_v3_2_3b_instruct");
        assert!(!c[0].vlm && c[0].llm);
        assert!(c[1].vlm && c[1].quantized);
        assert_eq!(c[1].chipsets.len(), 2);
        assert!(parse_catalog("{}").is_err());
        assert!(parse_catalog("not json").is_err());
    }

    #[test]
    fn parses_perf_rows_sorted_by_context() {
        let rows = parse_perf(PERF).unwrap();
        assert_eq!(rows.iter().map(|r| r.context_length).collect::<Vec<_>>(), vec![512, 1024, 4096]);
        assert_eq!(rows[0].decode_tps, None);
        assert_eq!(rows[0].prefill_tps, Some(1356.1));
        assert_eq!(rows[2].decode_tps, Some(12.9));
        assert_eq!(rows[2].precision, "w4a16");
        assert_eq!(rows[2].device, "Snapdragon X Elite CRD");
        assert!(parse_perf(r#"{"performance_metrics":[]}"#).unwrap().is_empty());
    }

    #[test]
    fn validates_argv_values_and_picks_chipset() {
        assert!(validate_model_id("qwen3_4b_instruct_2507").is_ok());
        for bad in ["", "--help", "a b", "Qwen3", "a/b", "a;b", "-r"] {
            assert!(validate_model_id(bad).is_err(), "{bad}");
        }
        assert!(validate_chipset("qualcomm-snapdragon-x-elite").is_ok());
        assert!(validate_chipset("-c").is_err() && validate_chipset("x elite").is_err());
        assert!(validate_precision("w4a16").is_ok() && validate_precision("w4-a16").is_err());

        assert_eq!(guess_chipset("Snapdragon(R) X Elite - X1E78100 - Qualcomm(R) Oryon(TM) CPU"), Some("qualcomm-snapdragon-x-elite"));
        assert_eq!(guess_chipset("Snapdragon(R) X Plus - X1P64100"), Some("qualcomm-snapdragon-x-plus-8-core"));
        assert_eq!(guess_chipset("Snapdragon(R) X2 Elite Extreme"), Some("qualcomm-snapdragon-x2-elite"));
        assert_eq!(guess_chipset("11th Gen Intel(R) Core(TM) i7-11850H"), None);
        assert_eq!(default_chipset("11th Gen Intel(R) Core(TM) i7-11850H"), "qualcomm-snapdragon-x-elite");
    }

    #[test]
    fn python_versions() {
        assert_eq!(parse_python_version("Python 3.10.11\r\n"), Some((3, 10)));
        assert_eq!(parse_python_version("nope"), None);
        assert!(python_supported((3, 10)) && python_supported((3, 13)));
        assert!(!python_supported((3, 9)) && !python_supported((3, 14)) && !python_supported((2, 7)));
    }

    #[test]
    fn pip_install_needs_no_compiler_for_pyyaml() {
        let cmd = pip_install(Path::new("venv"), PACKAGE);
        let cmd = cmd.as_std();
        assert!(cmd.get_envs().any(|(k, v)| k == "PYYAML_FORCE_LIBYAML" && v == Some("0".as_ref())));
        assert_eq!(cmd.get_args().last(), Some(PACKAGE.as_ref()));
    }

    #[test]
    fn fetch_path_is_the_last_line_that_exists() {
        let d = std::env::temp_dir().join(format!("gx-fetchpath-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let out = format!("downloading...\n{}\nUserWarning: noisy\n  warnings.warn(msg)\n\n", d.display());
        assert_eq!(parse_fetch_path(&out), Some(d.clone()));
        assert_eq!(parse_fetch_path("  \nC:\\no\\such\\bundle\n"), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_venv_without_pip_is_rebuilt() {
        let Some((spec, _)) = find_python().await else {
            eprintln!("skipped: no system Python 3.10-3.13");
            return;
        };
        let d = std::env::temp_dir().join(format!("gx-venv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        // What an interrupted `python -m venv` leaves behind.
        let spec = spec.to_string_lossy().to_string();
        let mut parts = spec.split(' ');
        let mut cmd = Command::new(parts.next().unwrap());
        cmd.args(parts).args(["-m", "venv", "--without-pip"]).arg(&d);
        run_capture(cmd, Duration::from_secs(120)).await.unwrap();
        assert!(venv_python(&d).is_file() && !venv_has_pip(&d).await);

        ensure_venv(&d, Arc::new(Notify::new()), &mut |_: &str| {}).await.unwrap();
        assert!(venv_has_pip(&d).await);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Fake `qai-hub-models.cmd`: checks argv and prints the extracted path.
    #[cfg(windows)]
    #[tokio::test]
    async fn fetch_bundle_and_perf_run_the_cli() {
        let d = std::env::temp_dir().join(format!("geniex-studio-aihub-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out_dir = d.join("out");
        let bundle = out_dir.join("qwen3_4b");
        std::fs::create_dir_all(&bundle).unwrap();
        let cli = d.join("qai-hub-models.cmd");
        let perf_json = PERF.replace('\n', "").replace('"', "\\\"");
        let script = format!(
            "@echo off\r\nif not \"%PYTHONUTF8%\"==\"1\" exit /b 7\r\nif not \"%PYTHONIOENCODING%\"==\"utf-8\" exit /b 8\r\nif \"%1\"==\"fetch\" (echo downloading 10%%& echo {}& echo UserWarning: late 1>&2& exit /b 0)\r\nif \"%1\"==\"perf\" (echo {}& exit /b 0)\r\nexit /b 2\r\n",
            bundle.display(),
            perf_json.replace('%', "%%").replace('&', "^&").replace('|', "^|").replace('<', "^<").replace('>', "^>"),
        );
        std::fs::write(&cli, script).unwrap();

        let mut lines = Vec::new();
        let got = fetch_bundle(&cli, "qwen3_4b", "qualcomm-snapdragon-x-elite", Some("w4a16"), &out_dir, Arc::new(Notify::new()), |l| lines.push(l.to_string()))
            .await
            .unwrap();
        assert_eq!(got, bundle);
        assert_eq!(lines.first().map(String::as_str), Some("downloading 10%"));

        assert!(fetch_bundle(&cli, "--evil", "x", None, &out_dir, Arc::new(Notify::new()), |_| {}).await.is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
