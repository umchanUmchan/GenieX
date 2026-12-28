//! Qualcomm AI Hub Workbench bridge (the user's own Compile/Link jobs).
//!
//! The official `qai-hub` client runs inside the isolated venv. Its API token comes
//! from the Windows Credential Manager (see `vault`) and reaches the client through a
//! private, short-lived home directory (`~/.qai_hub/client.ini`), removed afterwards,
//! so the token is never written into the user's real profile or the app database.
//!
//! Converting a model is `compile` (model file to a DLC) and then `link` (DLC to a context
//! binary for one Hexagon NPU), the same two jobs `qai_hub_models` uses for its
//! `qnn_context_binary` target.

use super::aihub::python_command;
use super::proc::{run_capture, run_streaming};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::Notify;

const SCRIPT: &str = include_str!("../../bridge/aihub_jobs.py");
pub const CLIENT_PACKAGE: &str = "qai-hub";
const HOME_PREFIX: &str = "geniexstudio-qai-";

pub fn client_exe(pyenv: &Path) -> PathBuf {
    pyenv.join("Scripts").join("qai-hub.exe")
}

pub fn python_exe(pyenv: &Path) -> PathBuf {
    pyenv.join("Scripts").join("python.exe")
}

pub fn client_installed(pyenv: &Path) -> bool {
    client_exe(pyenv).is_file()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudJob {
    pub id: String,
    /// `compile` or `link`.
    pub kind: String,
    pub name: String,
    pub device: String,
    pub state: String,
    pub success: bool,
    pub date: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Downloaded {
    pub path: String,
    pub bytes: u64,
    /// A `.zip` can be imported as a GenieX bundle; anything else is only kept.
    pub is_zip: bool,
}

/// A device AI Hub can build a context binary for.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudDevice {
    pub name: String,
    pub os: String,
    pub chipset: String,
    /// Hexagon NPU generation, such as `v73`.
    pub hexagon: String,
    pub windows: bool,
    /// Without it the NPU runs quantized models only.
    pub fp16: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelInput {
    pub name: String,
    /// `None` is a dynamic dimension: the NPU needs a number there.
    pub shape: Vec<Option<u32>>,
    pub dtype: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelFile {
    pub name: String,
    pub bytes: u64,
}

/// What a local model file is and exactly which files an upload would send.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelInspection {
    /// `onnx`, `exported` (.pt2), `torchscript` or `dlc`.
    pub kind: String,
    pub files: Vec<ModelFile>,
    pub bytes: u64,
    /// Known for ONNX only.
    pub inputs: Vec<ModelInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertInput {
    pub name: String,
    pub shape: Vec<u32>,
    pub dtype: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertRequest {
    pub path: String,
    pub device: String,
    pub device_os: String,
    pub name: String,
    /// `context_binary` or `dlc`.
    pub output: String,
    /// Empty: the model's own input shapes are used.
    pub inputs: Vec<ConvertInput>,
    /// Empty: AI Hub's default QAIRT version.
    pub qairt_version: String,
    pub compile_options: String,
    pub link_options: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRequest {
    pub job_ids: Vec<String>,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Submitted {
    pub compile_job: Option<CloudJob>,
    pub link_job: Option<CloudJob>,
    /// The compile job was accepted but the link job after it was not.
    pub link_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JobDetail {
    #[serde(flatten)]
    pub job: CloudJob,
    /// Why the job failed, in AI Hub's words.
    pub message: String,
    pub options: String,
}

// ---- job options ------------------------------------------------------------------

const DTYPES: [&str; 9] = ["float32", "float16", "int8", "int16", "int32", "int64", "uint8", "uint16", "bool"];

/// Joins option strings and merges every `--qnn_options` into one: AI Hub takes a single
/// `;`-separated list there. For a repeated key the first value wins.
fn merge_options(parts: &[&str]) -> String {
    let joined = parts.join(" ");
    let mut rest: Vec<&str> = Vec::new();
    let mut qnn: Vec<&str> = Vec::new();
    let mut words = joined.split_whitespace();
    while let Some(w) = words.next() {
        let list = match w.strip_prefix("--qnn_options") {
            Some("") => words.next().unwrap_or(""),
            Some(v) if v.starts_with('=') => &v[1..],
            _ => {
                rest.push(w);
                continue;
            }
        };
        for item in list.split(';').filter(|i| !i.is_empty()) {
            let key = item.split('=').next();
            if !qnn.iter().any(|q| q.split('=').next() == key) {
                qnn.push(item);
            }
        }
    }
    let mut out = rest.join(" ");
    if !qnn.is_empty() {
        out = format!("{out} --qnn_options {}", qnn.join(";"));
    }
    out.trim().to_string()
}

fn qairt_option(version: &str) -> Result<String, String> {
    let v = version.trim();
    let numeric = v.split('.').count() >= 2 && v.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    match v {
        "" | "default" => Ok(String::new()),
        "latest" => Ok("--qairt_version latest".into()),
        _ if numeric => Ok(format!("--qairt_version {v}")),
        _ => Err(format!("\"{v}\" is not a QAIRT version. Use a number such as 2.51, or leave it empty.")),
    }
}

/// The graph inside the context binary is named after the job, so that graphs of several
/// jobs stay apart when they are linked together.
fn graph_name(name: &str) -> String {
    let mut g: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' }).collect();
    while g.contains("__") {
        g = g.replace("__", "_");
    }
    let g: String = g.trim_matches('_').chars().take(48).collect();
    match g.chars().next() {
        None => "model".into(),
        Some(c) if c.is_ascii_digit() => format!("m_{g}"),
        _ => g,
    }
}

fn validate_name(name: &str) -> Result<&str, String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 100 || n.chars().any(char::is_control) {
        return Err("Give the job a name of 1 to 100 characters.".into());
    }
    Ok(n)
}

/// The request file the bridge reads: checked values and the final option strings.
pub fn submit_payload(r: &ConvertRequest) -> Result<Value, String> {
    let name = validate_name(&r.name)?;
    if r.device.trim().is_empty() {
        return Err("Choose a target device first.".into());
    }
    if !matches!(r.output.as_str(), "context_binary" | "dlc") {
        return Err(format!("unknown output \"{}\"", r.output));
    }
    for o in [&r.compile_options, &r.link_options] {
        for (flag, hint) in [("--target_runtime", "The output is chosen above"), ("--qairt_version", "Use the QAIRT version field")] {
            if o.split_whitespace().any(|w| w == flag || w.starts_with(&format!("{flag}="))) {
                return Err(format!("{hint}: remove {flag} from the extra options."));
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    for i in &r.inputs {
        if i.name.trim().is_empty() || !seen.insert(i.name.as_str()) {
            return Err("Every model input needs its own name.".into());
        }
        if i.shape.contains(&0) || i.shape.iter().any(|d| *d > i32::MAX as u32) {
            return Err(format!("The shape of input \"{}\" needs whole numbers above 0.", i.name));
        }
        if !DTYPES.contains(&i.dtype.as_str()) {
            return Err(format!("\"{}\" is not a supported type for input \"{}\".", i.dtype, i.name));
        }
    }
    let qairt = qairt_option(&r.qairt_version)?;
    let graph = format!("--qnn_options context_enable_graphs={}", graph_name(name));
    Ok(json!({
        "path": r.path,
        "device": r.device,
        "deviceOs": r.device_os,
        "name": name,
        "output": r.output,
        "inputs": r.inputs.iter().map(|i| json!({"name": i.name, "shape": i.shape, "dtype": i.dtype})).collect::<Vec<_>>(),
        // Extra options first: they win over the graph name set here.
        "compileOptions": merge_options(&["--target_runtime qnn_dlc", &qairt, &r.compile_options, &graph]),
        "linkOptions": merge_options(&[&qairt, &r.link_options]),
    }))
}

pub fn link_payload(r: &LinkRequest) -> Result<Value, String> {
    let name = validate_name(&r.name)?;
    if r.job_ids.is_empty() || r.job_ids.len() > 16 {
        return Err("Select 1 to 16 compile jobs to link.".into());
    }
    for id in &r.job_ids {
        validate_job_id(id)?;
    }
    Ok(json!({"jobIds": r.job_ids, "name": name, "linkOptions": ""}))
}

// ---- output parsing -------------------------------------------------------------

/// The bridge prints exactly one JSON object as its last line; the client may print
/// progress before it, so only the last line that parses as an object counts.
pub fn last_json(out: &str) -> Option<Value> {
    out.lines()
        .rev()
        .map(str::trim)
        .filter(|l| l.starts_with('{'))
        .find_map(|l| serde_json::from_str::<Value>(l).ok())
}

fn bridge_error(v: &Value) -> Option<String> {
    v.get("error").and_then(Value::as_str).map(str::to_string)
}

pub fn parse_jobs(out: &str) -> Result<Vec<CloudJob>, String> {
    let v = last_json(out).ok_or("The AI Hub bridge returned no result.")?;
    if let Some(e) = bridge_error(&v) {
        return Err(e);
    }
    let s = |j: &Value, k: &str| j.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let jobs = v.get("jobs").and_then(Value::as_array).ok_or("The AI Hub bridge result has no job list.")?;
    Ok(jobs
        .iter()
        .filter(|j| !s(j, "id").is_empty())
        .map(|j| CloudJob {
            id: s(j, "id"),
            kind: s(j, "kind"),
            name: s(j, "name"),
            device: s(j, "device"),
            state: s(j, "state"),
            success: j.get("success").and_then(Value::as_bool).unwrap_or(false),
            date: s(j, "date"),
            url: s(j, "url"),
        })
        .collect())
}

/// Reads a bridge result, or one field of it, into its type.
pub fn parse_result<T: serde::de::DeserializeOwned>(out: &str, field: Option<&str>) -> Result<T, String> {
    let mut v = last_json(out).ok_or("The AI Hub bridge returned no result.")?;
    if let Some(e) = bridge_error(&v) {
        return Err(e);
    }
    let v = match field {
        Some(f) => v.get_mut(f).map(Value::take).ok_or("The AI Hub bridge returned an incomplete result.")?,
        None => v,
    };
    serde_json::from_value(v).map_err(|e| format!("The AI Hub bridge returned an unexpected result: {e}"))
}

pub fn parse_download(out: &str) -> Result<Downloaded, String> {
    let v = last_json(out).ok_or("The AI Hub bridge returned no result.")?;
    if let Some(e) = bridge_error(&v) {
        return Err(e);
    }
    let path = v.get("path").and_then(Value::as_str).ok_or("The AI Hub bridge result has no file path.")?;
    Ok(Downloaded {
        is_zip: is_zip_download(Path::new(path)),
        path: path.to_string(),
        bytes: v.get("bytes").and_then(Value::as_u64).unwrap_or(0),
    })
}

/// The client gives a download its real extension, so a telling name decides: a `.dlc` is a
/// ZIP container inside, but it must stay a `.dlc`. Only a name that says nothing (`.bin`, or
/// no extension) is judged by its content.
fn is_zip_download(p: &Path) -> bool {
    match p.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("zip") => true,
        None | Some("bin") => looks_like_zip(p),
        Some(_) => false,
    }
}

/// ZIP files start with `PK\x03\x04`.
fn looks_like_zip(p: &Path) -> bool {
    use std::io::Read;
    let mut magic = [0u8; 4];
    std::fs::File::open(p).and_then(|mut f| f.read_exact(&mut magic)).is_ok() && magic == *b"PK\x03\x04"
}

pub fn parse_check(out: &str) -> Result<usize, String> {
    let v = last_json(out).ok_or("The AI Hub bridge returned no result.")?;
    if let Some(e) = bridge_error(&v) {
        return Err(e);
    }
    Ok(v.get("devices").and_then(Value::as_u64).unwrap_or(0) as usize)
}

/// The client saves downloads as `.bin`; a ZIP inside needs the `.zip` name for `geniex pull`.
pub fn normalize_zip_name(d: Downloaded) -> Result<Downloaded, String> {
    let p = Path::new(&d.path);
    if !d.is_zip || p.extension().map(|e| e.eq_ignore_ascii_case("zip")).unwrap_or(false) {
        return Ok(d);
    }
    let renamed = p.with_extension("zip");
    std::fs::rename(p, &renamed).map_err(|e| format!("cannot rename the download: {e}"))?;
    Ok(Downloaded { path: renamed.to_string_lossy().to_string(), ..d })
}

pub fn validate_job_id(id: &str) -> Result<(), String> {
    let ok = (3..=64).contains(&id.len())
        && !id.starts_with('-')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if ok { Ok(()) } else { Err(format!("\"{id}\" is not a valid AI Hub job id")) }
}

// ---- private home ---------------------------------------------------------------

/// A throwaway home directory holding the client config for one bridge call.
pub struct PrivateHome {
    dir: PathBuf,
}

impl PrivateHome {
    pub fn path(&self) -> &Path {
        &self.dir
    }

    /// Temporary files (a zipped model, a partial download) go here too, so that a cancelled
    /// transfer leaves nothing behind.
    pub fn env(&self) -> Vec<(String, String)> {
        let d = self.dir.to_string_lossy().to_string();
        ["USERPROFILE", "HOME", "TEMP", "TMP", "TMPDIR"].iter().map(|k| (k.to_string(), d.clone())).collect()
    }

    /// Creates the directory and lets the official CLI write `client.ini` into it.
    pub async fn create(configure_exe: &Path, token: &str) -> Result<Self, String> {
        let dir = std::env::temp_dir().join(format!("{HOME_PREFIX}{:08x}{:08x}", rand::random::<u32>(), rand::random::<u32>()));
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create a private folder: {e}"))?;
        let home = Self { dir };
        let mut cmd = python_command(configure_exe);
        cmd.args(["configure", "--api_token", token, "--no-verbose"]);
        for (k, v) in home.env() {
            cmd.env(k, v);
        }
        let (code, _out, err) = run_capture(cmd, Duration::from_secs(60)).await?;
        if code != 0 {
            // The token must not leak through an error message.
            let tail = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output").replace(token, "***");
            return Err(format!("qai-hub configure failed (exit {code}): {tail}"));
        }
        Ok(home)
    }
}

impl Drop for PrivateHome {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Removes private homes that an earlier run left behind: closing the app mid-download skips
/// `Drop`, and the folder still holds the API token. Returns how many were removed.
pub fn sweep_stale_homes() -> usize {
    sweep_homes(&std::env::temp_dir(), Duration::from_secs(60 * 60))
}

fn sweep_homes(root: &Path, min_age: Duration) -> usize {
    let stale = |m: std::fs::Metadata| {
        m.is_dir() && m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age >= min_age)
    };
    std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(HOME_PREFIX) && e.metadata().is_ok_and(stale))
        .filter(|e| std::fs::remove_dir_all(e.path()).is_ok())
        .count()
}

fn script_path(pyenv: &Path) -> Result<PathBuf, String> {
    let p = pyenv.join("geniex_studio_aihub_jobs.py");
    // Calls can overlap: rewriting the file each time could hand another call half a script.
    if std::fs::read(&p).map(|old| old != SCRIPT.as_bytes()).unwrap_or(true) {
        std::fs::write(&p, SCRIPT).map_err(|e| format!("cannot write the bridge script: {e}"))?;
    }
    Ok(p)
}

fn script_command(python: &Path, script: &Path, args: &[&str], home: &PrivateHome, extra_env: &[(String, String)]) -> Command {
    let mut cmd = python_command(python);
    cmd.arg(script).args(args);
    for (k, v) in home.env().into_iter().chain(extra_env.iter().cloned()) {
        cmd.env(k, v);
    }
    cmd
}

// ---- operations -------------------------------------------------------------------

/// Installs the official `qai-hub` client into the (already created) bridge venv.
pub async fn install_client(pyenv: &Path, cancel: Arc<Notify>, mut on_line: impl FnMut(&str) + Send) -> Result<(), String> {
    if !python_exe(pyenv).is_file() {
        return Err("The bridge environment does not exist yet: set it up in the AI Hub Store first.".into());
    }
    let mut pip = python_command(python_exe(pyenv));
    pip.args(["-m", "pip", "install", "--disable-pip-version-check", "--upgrade", CLIENT_PACKAGE]);
    let out = run_streaming(pip, cancel, &mut on_line).await?;
    if out.code != 0 {
        return Err(format!("pip install {CLIENT_PACKAGE} failed: {}", out.tail.join(" | ")));
    }
    if !client_installed(pyenv) {
        return Err("pip finished but qai-hub.exe is missing".into());
    }
    Ok(())
}

pub async fn check(pyenv: &Path, token: &str, extra_env: &[(String, String)]) -> Result<usize, String> {
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let (code, out, err) = run_capture(script_command(&python_exe(pyenv), &script, &["check"], &home, extra_env), Duration::from_secs(90)).await?;
    finish(code, &out, &err).and_then(|o| parse_check(&o))
}

pub async fn list_jobs(pyenv: &Path, token: &str, limit: u32, extra_env: &[(String, String)]) -> Result<Vec<CloudJob>, String> {
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let args = ["list", &limit.to_string()];
    let (code, out, err) = run_capture(script_command(&python_exe(pyenv), &script, &args, &home, extra_env), Duration::from_secs(120)).await?;
    finish(code, &out, &err).and_then(|o| parse_jobs(&o))
}

pub async fn list_devices(pyenv: &Path, token: &str, extra_env: &[(String, String)]) -> Result<Vec<CloudDevice>, String> {
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let (code, out, err) = run_capture(script_command(&python_exe(pyenv), &script, &["devices"], &home, extra_env), Duration::from_secs(90)).await?;
    finish(code, &out, &err).and_then(|o| parse_result(&o, Some("devices")))
}

pub async fn job_detail(pyenv: &Path, token: &str, job_id: &str, extra_env: &[(String, String)]) -> Result<JobDetail, String> {
    validate_job_id(job_id)?;
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let (code, out, err) = run_capture(script_command(&python_exe(pyenv), &script, &["detail", job_id], &home, extra_env), Duration::from_secs(90)).await?;
    finish(code, &out, &err).and_then(|o| parse_result(&o, Some("job")))
}

/// Reads a model file on this PC. Needs neither the token nor the network.
pub async fn inspect_model(pyenv: &Path, path: &str) -> Result<ModelInspection, String> {
    let mut cmd = python_command(python_exe(pyenv));
    cmd.arg(script_path(pyenv)?).args(["inspect", path]);
    let (code, out, err) = run_capture(cmd, Duration::from_secs(120)).await?;
    finish(code, &out, &err).and_then(|o| parse_result(&o, None))
}

/// Runs `submit` or `link`. The request travels in a file inside the private home, because
/// model names and options are the user's text and do not belong on a command line.
pub async fn submit(
    pyenv: &Path,
    token: &str,
    command: &str,
    payload: &Value,
    cancel: Arc<Notify>,
    extra_env: &[(String, String)],
    mut on_line: impl FnMut(&str) + Send,
) -> Result<Submitted, String> {
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let request = home.path().join("request.json");
    std::fs::write(&request, payload.to_string()).map_err(|e| format!("cannot write the request: {e}"))?;
    let request = request.to_string_lossy().to_string();
    let cmd = script_command(&python_exe(pyenv), &script, &[command, &request], &home, extra_env);
    let mut last = String::new();
    let res = run_streaming(cmd, cancel, |l| {
        if l.starts_with('{') {
            last = l.to_string();
        } else {
            on_line(l);
        }
    })
    .await?;
    finish(res.code, &last, &res.tail.join("\n")).and_then(|o| parse_result(&o, None))
}

pub async fn download_job(
    pyenv: &Path,
    token: &str,
    job_id: &str,
    out_dir: &Path,
    cancel: Arc<Notify>,
    extra_env: &[(String, String)],
    mut on_line: impl FnMut(&str) + Send,
) -> Result<Downloaded, String> {
    validate_job_id(job_id)?;
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let out_s = out_dir.to_string_lossy().to_string();
    let cmd = script_command(&python_exe(pyenv), &script, &["download", job_id, &out_s], &home, extra_env);
    let mut lines: Vec<String> = Vec::new();
    let res = run_streaming(cmd, cancel, |l| {
        on_line(l);
        lines.push(l.to_string());
    })
    .await?;
    finish(res.code, &lines.join("\n"), "").and_then(|o| parse_download(&o)).and_then(normalize_zip_name)
}

/// A non-zero exit with a parseable `{"error"}` is reported with the bridge's own message.
fn finish(code: i32, stdout: &str, stderr: &str) -> Result<String, String> {
    if let Some(e) = last_json(stdout).as_ref().and_then(bridge_error) {
        return Err(e);
    }
    if code != 0 {
        let tail = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output");
        return Err(format!("The AI Hub bridge failed (exit {code}): {tail}"));
    }
    Ok(stdout.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_last_json_object_and_ignores_client_noise() {
        let out = "Downloading 10%\n{\"progress\": 1}\nwarning: x\n\n{\"jobs\": []}\n";
        assert_eq!(last_json(out).unwrap()["jobs"], serde_json::json!([]));
        assert!(last_json("no json here\n[1,2]").is_none());
    }

    #[test]
    fn parses_jobs_errors_and_downloads() {
        let ok = r#"{"jobs":[{"id":"jg9x4m2kp","kind":"compile","name":"Qwen3","device":"Snapdragon X Elite CRD","state":"SUCCESS","success":true,"date":"2026-12-01T10:00:00","url":"https://app.aihub.qualcomm.com/jobs/jg9x4m2kp"},{"id":"","kind":"link"}]}"#;
        let jobs = parse_jobs(ok).unwrap();
        assert_eq!(jobs.len(), 1, "rows without an id are dropped");
        assert_eq!((jobs[0].kind.as_str(), jobs[0].success, jobs[0].device.as_str()), ("compile", true, "Snapdragon X Elite CRD"));
        assert_eq!(parse_jobs(r#"{"error":"AI Hub rejected the API token."}"#).unwrap_err(), "AI Hub rejected the API token.");
        assert!(parse_jobs("garbage").is_err());
        assert!(parse_jobs(r#"{"other":1}"#).is_err());

        let d = parse_download(r#"{"path":"C:\\x\\job.zip","bytes":12}"#).unwrap();
        assert!(d.is_zip && d.bytes == 12);
        assert!(!parse_download(r#"{"path":"C:\\x\\job.bin"}"#).unwrap().is_zip);
        assert_eq!(parse_check(r#"{"ok":true,"devices":7}"#).unwrap(), 7);
    }

    fn request() -> ConvertRequest {
        ConvertRequest {
            path: "C:\\models\\net.onnx".into(),
            device: "Snapdragon X Elite CRD".into(),
            device_os: "11".into(),
            name: " MobileNet V2 (224) ".into(),
            output: "context_binary".into(),
            inputs: vec![ConvertInput { name: "image".into(), shape: vec![1, 3, 224, 224], dtype: "float32".into() }],
            qairt_version: String::new(),
            compile_options: String::new(),
            link_options: String::new(),
        }
    }

    #[test]
    fn a_conversion_compiles_to_a_dlc_with_a_named_graph() {
        let v = submit_payload(&request()).unwrap();
        assert_eq!(v["name"], "MobileNet V2 (224)");
        assert_eq!(v["compileOptions"], "--target_runtime qnn_dlc --qnn_options context_enable_graphs=mobilenet_v2_224");
        assert_eq!(v["linkOptions"], "");
        assert_eq!(v["inputs"][0]["shape"], json!([1, 3, 224, 224]));
        assert_eq!((graph_name("한글"), graph_name("3d-net")), ("model".into(), "m_3d_net".into()));
    }

    #[test]
    fn extra_options_share_one_qnn_options_flag_and_one_qairt_version() {
        let mut r = request();
        r.qairt_version = " 2.51 ".into();
        r.compile_options = "--truncate_64bit_io --qnn_options default_graph_htp_precision=FLOAT16".into();
        r.link_options = "--qnn_options=a=1 --qnn_options a=2;b=3".into();
        let v = submit_payload(&r).unwrap();
        assert_eq!(
            v["compileOptions"],
            "--target_runtime qnn_dlc --qairt_version 2.51 --truncate_64bit_io --qnn_options default_graph_htp_precision=FLOAT16;context_enable_graphs=mobilenet_v2_224"
        );
        assert_eq!(v["linkOptions"], "--qairt_version 2.51 --qnn_options a=1;b=3");
    }

    #[test]
    fn bad_requests_are_refused_before_anything_is_uploaded() {
        let broken: [fn(&mut ConvertRequest); 9] = [
            |r| r.name = "  ".into(),
            |r| r.device = String::new(),
            |r| r.output = "gguf".into(),
            |r| r.inputs[0].shape = vec![1, 0],
            |r| r.inputs[0].dtype = "complex64".into(),
            |r| r.inputs.push(r.inputs[0].clone()),
            |r| r.qairt_version = "2.51 --x".into(),
            |r| r.compile_options = "--target_runtime tflite".into(),
            |r| r.link_options = "--qairt_version=2.40".into(),
        ];
        for (i, f) in broken.iter().enumerate() {
            let mut r = request();
            f(&mut r);
            assert!(submit_payload(&r).is_err(), "case {i}");
        }
        assert!(link_payload(&LinkRequest { job_ids: vec![], name: "x".into() }).is_err());
        assert!(link_payload(&LinkRequest { job_ids: vec!["../x".into()], name: "x".into() }).is_err());
        assert!(link_payload(&LinkRequest { job_ids: vec!["jaaaa1".into(), "jbbbb2".into()], name: "x".into() }).is_ok());
    }

    #[test]
    fn parses_inspections_submissions_and_details() {
        let i: ModelInspection =
            parse_result(r#"{"kind":"onnx","files":[{"name":"a.onnx","bytes":5}],"bytes":5,"inputs":[{"name":"x","shape":[null,3],"dtype":"float32"}]}"#, None).unwrap();
        assert_eq!(i.inputs[0].shape, [None, Some(3)]);
        let job = r#"{"id":"jaaaa1","kind":"compile","name":"n","device":"d","state":"CREATED","success":false,"date":"","url":""}"#;
        let s: Submitted = parse_result(&format!(r#"{{"compileJob":{job},"linkJob":null,"linkError":"no"}}"#), None).unwrap();
        assert_eq!((s.compile_job.unwrap().id.as_str(), s.link_job, s.link_error.as_deref()), ("jaaaa1", None, Some("no")));
        let d: JobDetail = parse_result(&format!(r#"{{"job":{},"message":"m","options":""}}}}"#, &job[..job.len() - 1]), Some("job")).unwrap();
        assert_eq!((d.job.id.as_str(), d.message.as_str()), ("jaaaa1", "m"));
        assert!(serde_json::to_value(&d).unwrap()["id"] == "jaaaa1", "flattened for the UI");
        assert_eq!(parse_result::<Submitted>(r#"{"error":"nope"}"#, None).unwrap_err(), "nope");
        assert!(parse_result::<Vec<CloudDevice>>("{}", Some("devices")).is_err());
    }

    #[test]
    fn job_ids_are_checked_before_they_reach_a_command_line() {
        assert!(validate_job_id("jg9x4m2kp").is_ok());
        assert!(validate_job_id("job_1-b").is_ok());
        for bad in ["", "ab", "-rf", "a b", "a;b", "../x", &"x".repeat(80)] {
            assert!(validate_job_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn zip_downloads_get_a_zip_name_and_other_files_are_left_alone() {
        let d = std::env::temp_dir().join(format!("gx-zipname-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let bin = d.join("job.bin");
        std::fs::write(&bin, b"PK\x03\x04x").unwrap();
        let info = parse_download(&format!("{{\"path\":{}}}", serde_json::to_string(&bin.to_string_lossy()).unwrap())).unwrap();
        let r = normalize_zip_name(info).unwrap();
        assert!(r.path.ends_with("job.zip") && Path::new(&r.path).is_file() && !bin.exists());
        let other = d.join("raw.bin");
        std::fs::write(&other, b"data").unwrap();
        let info = parse_download(&format!("{{\"path\":{}}}", serde_json::to_string(&other.to_string_lossy()).unwrap())).unwrap();
        assert_eq!(normalize_zip_name(info).unwrap().path, other.to_string_lossy());
        // A DLC starts like a ZIP, yet renaming it would make it unusable for linking.
        for (name, saved_as, zip) in [("job.dlc", "job.dlc", false), ("job.v2.DLC", "job.v2.DLC", false), ("job", "job.zip", true), ("job.onnx.zip", "job.onnx.zip", true)] {
            let file = d.join(name);
            std::fs::write(&file, b"PK\x03\x04x").unwrap();
            let info = parse_download(&format!("{{\"path\":{}}}", serde_json::to_string(&file.to_string_lossy()).unwrap())).unwrap();
            let r = normalize_zip_name(info).unwrap();
            assert_eq!((Path::new(&r.path), r.is_zip), (d.join(saved_as).as_path(), zip), "{name}");
            assert!(d.join(saved_as).is_file());
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sweep_removes_only_old_private_homes() {
        let d = std::env::temp_dir().join(format!("gx-sweep-{}", std::process::id()));
        let home = d.join(format!("{HOME_PREFIX}abc"));
        std::fs::create_dir_all(home.join(".qai_hub")).unwrap();
        std::fs::create_dir_all(d.join("unrelated")).unwrap();
        assert_eq!(sweep_homes(&d, Duration::from_secs(3600)), 0, "a fresh home may be in use");
        assert_eq!(sweep_homes(&d, Duration::ZERO), 1);
        assert!(!home.exists() && d.join("unrelated").is_dir());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_zip_is_recognised_by_content_when_the_name_says_bin() {
        let d = std::env::temp_dir().join(format!("gx-zipmagic-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let (z, t) = (d.join("a.bin"), d.join("b.bin"));
        std::fs::write(&z, b"PK\x03\x04rest").unwrap();
        std::fs::write(&t, b"not a zip").unwrap();
        assert!(looks_like_zip(&z));
        assert!(!looks_like_zip(&t));
        assert!(!looks_like_zip(&d.join("missing")));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Drives the whole bridge with the system Python, a fake `qai-hub configure` and a fake
    /// `qai_hub` package: it proves the token reaches the client only through the private
    /// home, that errors are mapped, and that the home is removed. It does NOT prove the real
    /// AI Hub API matches (no token or network is used).
    #[cfg(windows)]
    #[tokio::test]
    async fn bridge_roundtrip_with_fakes_and_private_home_cleanup() {
        use crate::runtime::aihub::find_python;
        let Some((spec, _)) = find_python().await else {
            eprintln!("skipped: no system Python 3.10-3.13");
            return;
        };
        // Resolve the real interpreter behind the `py` launcher.
        let mut parts = spec.to_string_lossy().split(' ').map(str::to_string).collect::<Vec<_>>();
        let exe = parts.remove(0);
        let mut c = Command::new(exe);
        c.args(parts).args(["-c", "import sys;print(sys.executable)"]);
        let (_, py, _) = run_capture(c, Duration::from_secs(15)).await.unwrap();
        let py = PathBuf::from(py.trim());

        let base = std::env::temp_dir().join(format!("gx-cloud-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let pyenv = base.join("pyenv");
        let scripts = pyenv.join("Scripts");
        std::fs::create_dir_all(&scripts).unwrap();
        // The bridge expects Scripts\python.exe: a tiny .cmd shim is enough for the Command to run.
        let shim = scripts.join("python.cmd");
        std::fs::write(&shim, format!("@echo off\r\n\"{}\" %*\r\n", py.display())).unwrap();
        // fake `qai-hub configure --api_token T --no-verbose` writes %USERPROFILE%\.qai_hub\client.ini
        let cfg = scripts.join("qai-hub.cmd");
        std::fs::write(&cfg, "@echo off\r\nif not \"%1\"==\"configure\" exit /b 9\r\nmkdir \"%USERPROFILE%\\.qai_hub\" 2>nul\r\n(echo [default]& echo api_token = %3)> \"%USERPROFILE%\\.qai_hub\\client.ini\"\r\n").unwrap();

        let fake_pkg = base.join("site").join("qai_hub");
        std::fs::create_dir_all(&fake_pkg).unwrap();
        std::fs::write(
            fake_pkg.join("__init__.py"),
            r#"
import os, configparser, datetime, enum
def _token():
    c = configparser.ConfigParser(); c.read(os.path.join(os.path.expanduser("~"), ".qai_hub", "client.ini"))
    return c.get("default", "api_token", fallback="")
def _auth():
    if _token() != "good-token-123456": raise Exception("401 Unauthorized: bad api_token")
class JobType(enum.Enum):
    COMPILE = 1; LINK = 2; PROFILE = 3
class Dev:  name = "Snapdragon X Elite CRD"
class Code: name = "SUCCESS"
class St:  code = Code(); success = True
class Job:
    def __init__(s, i, t): s.job_id = i; s.job_type = t; s.name = "model " + i; s.device = Dev(); s.date = datetime.datetime(2026, 12, 1, 10); s.url = "https://app.aihub.qualcomm.com/jobs/" + i
    def get_status(s): return St()
    def get_target_model(s): return M()
class M:
    def download(s, path):
        open(path, "wb").write(b"PK\x03\x04fake"); return path
# Shape of the real qai-hub 0.61 client (checked against the installed package, 2026-12-18):
# there is no `get_jobs`; bulk listing returns JobSummary objects with `status` (a JobStatus
# value, not a method) and `device_name` (a string).
class JobSummary:
    def __init__(s, i, t, day): s.job_id = i; s.job_type = t; s.name = "model " + i; s.date = datetime.datetime(2026, 12, day, 10); s.username = "me"; s.status = St(); s.url = "https://app.aihub.qualcomm.com/jobs/" + i; s.device_name = "Snapdragon X Elite CRD"
_SUMMARIES = [JobSummary("jcccc3", JobType.LINK, 1), JobSummary("jbbbb2", JobType.PROFILE, 2), JobSummary("jaaaa1", JobType.COMPILE, 3)]
def get_devices(): _auth(); return [1, 2, 3]
def get_job_summaries(offset=0, limit=50, creator=None, state=None, type=None, project=None): _auth(); return [j for j in _SUMMARIES if type is None or j.job_type == type][offset:offset + limit]
def get_job(i): _auth(); return Job(i, JobType.COMPILE)
"#,
        )
        .unwrap();
        let env = vec![("PYTHONPATH".to_string(), base.join("site").to_string_lossy().to_string())];

        // The production code calls Scripts\python.exe and qai-hub.exe; here the shims stand in.
        let before: usize = std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("geniexstudio-qai-")).count();
        let home = PrivateHome::create(&cfg, "good-token-123456").await.unwrap();
        let ini = std::fs::read_to_string(home.path().join(".qai_hub").join("client.ini")).unwrap();
        assert!(ini.contains("good-token-123456"));
        let hp = home.path().to_path_buf();
        let script = script_path(&pyenv).unwrap();

        let run = |args: Vec<&str>| {
            let cmd = script_command(&shim, &script, &args, &home, &env);
            async move { run_capture(cmd, Duration::from_secs(60)).await }
        };
        let (code, out, err) = run(vec!["check"]).await.unwrap();
        assert_eq!(parse_check(&finish(code, &out, &err).unwrap()).unwrap(), 3, "stderr: {err}");
        let (code, out, err) = run(vec!["list", "50"]).await.unwrap();
        let jobs = parse_jobs(&finish(code, &out, &err).unwrap()).unwrap();
        assert_eq!(jobs.iter().map(|j| j.id.as_str()).collect::<Vec<_>>(), ["jaaaa1", "jcccc3"], "profile jobs are filtered out");
        assert_eq!((jobs[0].kind.as_str(), jobs[0].state.as_str(), jobs[0].success), ("compile", "SUCCESS", true));
        assert_eq!(jobs[0].device, "Snapdragon X Elite CRD", "summaries carry device_name");
        let outdir = base.join("dl");
        let (code, out, err) = run(vec!["download", "jaaaa1", outdir.to_str().unwrap()]).await.unwrap();
        let d = parse_download(&finish(code, &out, &err).unwrap()).unwrap();
        assert!(d.is_zip, "magic bytes mark it a zip even though it is named .bin: {d:?}");
        assert!(Path::new(&d.path).is_file());
        let (code, out, err) = run(vec!["download", "../etc", outdir.to_str().unwrap()]).await.unwrap();
        assert!(finish(code, &out, &err).unwrap_err().contains("not a valid job id"));
        drop(home);
        assert!(!hp.exists(), "the private home (with the token) is removed");

        // wrong token: mapped to a readable message, and the token never appears in it
        let bad = PrivateHome::create(&cfg, "wrong-token-9999999").await.unwrap();
        let cmd = script_command(&shim, &script, &["list", "10"], &bad, &env);
        let (code, out, err) = run_capture(cmd, Duration::from_secs(60)).await.unwrap();
        let e = finish(code, &out, &err).unwrap_err();
        assert!(e.contains("rejected the API token"), "{e}");
        assert!(!e.contains("wrong-token"));
        drop(bad);
        let after = std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("geniexstudio-qai-")).count();
        assert_eq!(before, after, "no private home left behind");
        let _ = std::fs::remove_dir_all(&base);
    }
}
