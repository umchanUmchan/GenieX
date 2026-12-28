//! Newer versions of what the app uses but does not contain: the Qualcomm GenieX CLI and the
//! `qai_hub_models_cli` package of the AI Hub bridge.
//!
//! The app only compares version numbers. The CLI is updated by its own `geniex update`, which
//! downloads Qualcomm's installer and checks its SHA-256, so nothing of it is redistributed.

use crate::commands_store::progress_sink;
use crate::commands_update::idle;
use crate::runtime::aihub;
use crate::runtime::geniex_local::GeniexLocalAdapter;
use crate::runtime::proc::run_capture;
use crate::runtime::x64_compat::download_client;
use crate::runtime::InstallProgress;
use crate::AppState;
use semver::Version;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::State;
use tokio::process::Command;

/// Where `geniex update` itself looks (qualcomm/GenieX, cli/cmd/geniex/update.go).
const GENIEX_RELEASES: &str = "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-geniex";
const PYPI: &str = "https://pypi.org/pypi";
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(30 * 60);
const INSTALL_LIMIT: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartVersion {
    pub current: String,
    pub latest: Option<String>,
    pub newer: bool,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineVersions {
    /// None when the part is not installed.
    pub geniex: Option<PartVersion>,
    pub aihub: Option<PartVersion>,
}

fn version(text: &str) -> Result<Version, String> {
    Version::parse(text.trim().trim_start_matches('v')).map_err(|_| format!("\"{}\" is not a version number", text.trim()))
}

fn compare(current: String, latest: Result<String, String>) -> PartVersion {
    let result = latest.and_then(|l| Ok((version(&l)?, version(&current)?)));
    match result {
        Ok((l, c)) => PartVersion { newer: l > c, current: c.to_string(), latest: Some(l.to_string()), error: None },
        Err(e) => PartVersion { current, latest: None, newer: false, error: Some(e) },
    }
}

/// `GenieX CLI Version:     v0.13.0` -> `0.13.0`.
fn parse_geniex_version(out: &str) -> Option<String> {
    let line = out.lines().find_map(|l| l.trim().strip_prefix("GenieX CLI Version:"))?;
    version(line).ok().map(|v| v.to_string())
}

async fn geniex_version(exe: &Path) -> Result<String, String> {
    let mut cmd = Command::new(exe);
    cmd.args(["version", "--skip-update"]);
    let (_, out, err) = run_capture(cmd, Duration::from_secs(20)).await?;
    parse_geniex_version(&out).ok_or_else(|| format!("geniex did not report its version: {}", err.trim()))
}

async fn get(url: String) -> Result<reqwest::Response, String> {
    download_client("GenieX-Studio")?
        .get(url)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())
}

async fn get_field(url: String, pointer: &str) -> Result<String, String> {
    let json: Value = get(url).await?.json().await.map_err(|e| e.to_string())?;
    json.pointer(pointer).and_then(Value::as_str).map(str::to_string).ok_or_else(|| "The version list has an unknown format.".to_string())
}

/// The version `geniex update` would install.
async fn latest_geniex(current: &str) -> Result<String, String> {
    // The CLI ignores new versions while the installer is not code-signed; so does this check.
    let signed = get(format!("{GENIEX_RELEASES}/windows-signed.txt")).await?.text().await.map_err(|e| e.to_string())?;
    if !signed.trim().eq_ignore_ascii_case("true") {
        return Ok(current.to_string());
    }
    get_field(format!("{GENIEX_RELEASES}/index.json"), "/latest_stable").await
}

/// Version of a package in a venv, read from its `<name>-<version>.dist-info` folder.
fn installed_package(site_packages: &Path, package: &str) -> Option<String> {
    let prefix = format!("{package}-");
    std::fs::read_dir(site_packages).ok()?.flatten().find_map(|e| {
        let name = e.file_name().to_string_lossy().to_lowercase();
        Some(name.strip_prefix(&prefix)?.strip_suffix(".dist-info")?.to_string())
    })
}

async fn check_geniex() -> Option<PartVersion> {
    let exe = GeniexLocalAdapter::find_exe()?;
    Some(match geniex_version(&exe).await {
        Ok(current) => {
            let latest = latest_geniex(&current).await;
            compare(current, latest)
        }
        Err(e) => PartVersion { current: String::new(), latest: None, newer: false, error: Some(e) },
    })
}

async fn check_aihub() -> Option<PartVersion> {
    let site = aihub::pyenv_dir().join("Lib").join("site-packages");
    let current = installed_package(&site, aihub::PACKAGE)?;
    let latest = get_field(format!("{PYPI}/{}/json", aihub::PACKAGE), "/info/version").await;
    Some(compare(current, latest))
}

#[tauri::command]
pub async fn engine_versions() -> EngineVersions {
    let (geniex, aihub) = tokio::join!(check_geniex(), check_aihub());
    EngineVersions { geniex, aihub }
}

/// The official installer removes the old version first, so it must be left to finish.
fn installer_running() -> bool {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let found = sys.processes().values().any(|p| p.name().to_string_lossy().to_lowercase().starts_with("geniex-cli-setup"));
    found
}

/// Registration of the CLI's installer under HKEY_CURRENT_USER (AppId in geniex-cli-setup.iss).
#[cfg(windows)]
const GENIEX_UNINSTALL_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{e9b30237-d65d-4a79-a7c0-f4e217e78f54}_is1";

/// The official installer first runs the registered uninstaller and silently gives up when that
/// file does not exist. Such a dead entry is removed here, so the installer writes the new version
/// over the old one. A working entry is left alone. Returns the path that was missing.
#[cfg(windows)]
fn drop_dead_uninstaller(key: &str) -> Result<Option<String>, String> {
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};

    let key = HSTRING::from(key);
    let mut buf = [0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let rc = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &key,
            w!("UninstallString"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut len),
        )
    };
    if rc.0 != 0 {
        return Ok(None);
    }
    let text = String::from_utf16_lossy(&buf[..(len as usize / 2).min(buf.len())]);
    let path = text.trim_end_matches('\0').trim().trim_matches('"').to_string();
    // Only a path that is certainly gone; "cannot tell" (no access, offline drive) keeps the entry.
    if !matches!(Path::new(&path).try_exists(), Ok(false)) {
        return Ok(None);
    }
    let rc = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &key, w!("UninstallString")) };
    if rc.0 != 0 {
        return Err(format!("the outdated GenieX registration could not be removed (error {})", rc.0));
    }
    Ok(Some(path))
}

fn last_line(out: &str) -> String {
    out.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("no output").to_string()
}

/// Runs `geniex update` and waits until the new version answers. Returns that version.
#[tauri::command]
pub async fn geniex_update(state: State<'_, AppState>, on_progress: Channel<InstallProgress>) -> Result<String, String> {
    idle(&state)?;
    let _slot = state.transfer.begin()?;
    let exe = GeniexLocalAdapter::find_exe().ok_or("The geniex CLI was not found.")?;
    let before = geniex_version(&exe).await?;
    let send = progress_sink(on_progress);
    let report = |stage: &str| send(InstallProgress { stage: stage.into(), downloaded: 0, total: None, message: String::new() });

    report("download");
    // A chat sent meanwhile waits here instead of starting the version that is being replaced.
    let _paused = state.local.pause().await;
    (state.log)("geniex", &format!("geniex update (from {before})"));
    #[cfg(windows)]
    if let Some(path) = drop_dead_uninstaller(GENIEX_UNINSTALL_KEY)? {
        (state.log)("geniex", &format!("the registered GenieX uninstaller is missing ({path}); installing over the old version"));
    }
    // Not in the app's Job Object, unlike every other child: the installer would inherit it, and
    // closing the app halfway would leave this PC without any GenieX.
    let mut cmd = Command::new(&exe);
    cmd.args(["update", "--silent", "--skip-update"]).stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = tokio::time::timeout(DOWNLOAD_LIMIT, cmd.output())
        .await
        .map_err(|_| "The download took too long.".to_string())?
        .map_err(|e| format!("failed to run geniex update: {e}"))?;
    let stdout = crate::runtime::proc::strip_ansi(&String::from_utf8_lossy(&out.stdout));
    if stdout.contains("Already up-to-date") {
        return Ok(before);
    }
    if !out.status.success() && !installer_running() {
        let stderr = crate::runtime::proc::strip_ansi(&String::from_utf8_lossy(&out.stderr));
        return Err(last_line(if stderr.trim().is_empty() { &stdout } else { &stderr }));
    }

    report("install");
    let started = Instant::now();
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if !installer_running() {
            if let Some(exe) = GeniexLocalAdapter::find_exe() {
                if let Ok(now) = geniex_version(&exe).await {
                    if now != before {
                        (state.log)("geniex", &format!("GenieX CLI is now {now}"));
                        return Ok(now);
                    }
                }
            }
            // The installer needs a moment to appear; after that, its absence means it gave up.
            if started.elapsed() > Duration::from_secs(20) {
                return Err("The GenieX installer ended without installing the new version.".to_string());
            }
        }
        if started.elapsed() > INSTALL_LIMIT {
            return Err("The GenieX installer is taking too long. Look for its window or try again later.".to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_version_the_cli_prints() {
        let out = "GenieX CLI Version:     v0.13.0\nQAIRT Runtime Version:  2.51\nLlamaCPP Runtime Hash:  56354d9\n";
        assert_eq!(parse_geniex_version(out).as_deref(), Some("0.13.0"));
        assert_eq!(parse_geniex_version("QAIRT Runtime Version:  2.51"), None);
        assert_eq!(parse_geniex_version("GenieX CLI Version: dev"), None);
    }

    #[test]
    fn only_a_higher_version_is_newer() {
        let newer = |c: &str, l: &str| compare(c.into(), Ok(l.into())).newer;
        assert!(newer("0.13.0", "v0.14.0"));
        assert!(newer("0.9.0", "0.10.0"));
        assert!(newer("0.14.0-rc.1", "v0.14.0"));
        assert!(!newer("0.14.0", "v0.14.0"));
        assert!(!newer("0.15.0", "v0.14.0"));
    }

    #[test]
    fn a_failed_lookup_is_reported_and_offers_nothing() {
        for latest in [Err("offline".to_string()), Ok("soon".to_string())] {
            let p = compare("0.13.0".into(), latest);
            assert!(!p.newer && p.latest.is_none() && p.error.is_some());
            assert_eq!(p.current, "0.13.0");
        }
    }

    #[test]
    fn finds_the_installed_package_version() {
        let dir = std::env::temp_dir().join(format!("geniex-site-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("qai_hub_models_cli-0.69.0.dist-info")).unwrap();
        std::fs::create_dir_all(dir.join("qai_hub_models_cli")).unwrap();
        std::fs::create_dir_all(dir.join("qai_hub-0.40.0.dist-info")).unwrap();
        let found = installed_package(&dir, aihub::PACKAGE);
        let missing = installed_package(&dir.join("none"), aihub::PACKAGE);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(found.as_deref(), Some("0.69.0"));
        assert_eq!(missing, None);
    }

    #[cfg(windows)]
    #[test]
    fn only_a_missing_uninstaller_is_dropped() {
        use windows::core::{w, HSTRING};
        use windows::Win32::System::Registry::{RegDeleteTreeW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};

        let name = format!(r"Software\GenieX Studio Test {}", std::process::id());
        let key = HSTRING::from(name.as_str());
        let set = |value: &str| {
            let wide: Vec<u16> = value.encode_utf16().chain([0]).collect();
            let rc = unsafe {
                RegSetKeyValueW(HKEY_CURRENT_USER, &key, w!("UninstallString"), REG_SZ.0, Some(wide.as_ptr().cast()), (wide.len() * 2) as u32)
            };
            assert_eq!(rc.0, 0);
        };
        let nothing = drop_dead_uninstaller(&name);
        let here = std::env::current_exe().unwrap();
        set(&format!("\"{}\"", here.display()));
        let working = drop_dead_uninstaller(&name);
        let gone = here.with_file_name("unins000-missing.exe").display().to_string();
        set(&format!("\"{gone}\""));
        let dead = drop_dead_uninstaller(&name);
        let again = drop_dead_uninstaller(&name);
        let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &key) };
        assert_eq!(nothing, Ok(None));
        assert_eq!(working, Ok(None));
        assert_eq!(dead, Ok(Some(gone)));
        assert_eq!(again, Ok(None));
    }

    #[test]
    fn the_last_line_explains_a_failure() {
        assert_eq!(last_line("a\nchecksum mismatch\n\n"), "checksum mismatch");
        assert_eq!(last_line(""), "no output");
    }
}
