//! Qualcomm AI Hub Workbench bridge (the user's own Compile/Link jobs).
//!
//! The official `qai-hub` client runs inside the isolated venv. Its API token comes
//! from the Windows Credential Manager (see `vault`) and reaches the client through a
//! private, short-lived home directory (`~/.qai_hub/client.ini`), removed afterwards,
//! so the token is never written into the user's real profile or the app database.

use super::aihub::python_command;
use super::proc::{run_capture, run_streaming};
use serde::Serialize;
use serde_json::Value;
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

#[derive(Debug, Clone, Serialize, PartialEq)]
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

pub fn parse_download(out: &str) -> Result<Downloaded, String> {
    let v = last_json(out).ok_or("The AI Hub bridge returned no result.")?;
    if let Some(e) = bridge_error(&v) {
        return Err(e);
    }
    let path = v.get("path").and_then(Value::as_str).ok_or("The AI Hub bridge result has no file path.")?;
    Ok(Downloaded {
        is_zip: path.to_lowercase().ends_with(".zip") || looks_like_zip(Path::new(path)),
        path: path.to_string(),
        bytes: v.get("bytes").and_then(Value::as_u64).unwrap_or(0),
    })
}

/// ZIP files start with `PK\x03\x04`; the client names downloads `.bin`, so look inside.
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
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.dir
    }

    pub fn env(&self) -> Vec<(String, String)> {
        let d = self.dir.to_string_lossy().to_string();
        vec![("USERPROFILE".into(), d.clone()), ("HOME".into(), d)]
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
    std::fs::write(&p, SCRIPT).map_err(|e| format!("cannot write the bridge script: {e}"))?;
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

pub async fn download_job(
    pyenv: &Path,
    token: &str,
    job_id: &str,
    out_dir: &Path,
    cancel: Arc<Notify>,
    extra_env: &[(String, String)],
) -> Result<Downloaded, String> {
    validate_job_id(job_id)?;
    let home = PrivateHome::create(&client_exe(pyenv), token).await?;
    let script = script_path(pyenv)?;
    let out_s = out_dir.to_string_lossy().to_string();
    let cmd = script_command(&python_exe(pyenv), &script, &["download", job_id, &out_s], &home, extra_env);
    let mut lines: Vec<String> = Vec::new();
    let res = run_streaming(cmd, cancel, |l| lines.push(l.to_string())).await?;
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
