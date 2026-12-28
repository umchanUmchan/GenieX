//! App updates from the GitHub releases of this repository.
//!
//! The updater plugin only installs a file signed with the private half of the key in
//! `tauri.conf.json`. The webview gets no updater permission: it can only call these commands.

use crate::commands_store::progress_sink;
use crate::runtime::InstallProgress;
use crate::AppState;
use serde::Serialize;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Error, UpdaterExt};

const BUSY: &str = "A reply or a benchmark is still running. Wait for it or stop it first.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: String,
}

fn explain(e: Error) -> String {
    match e {
        Error::ReleaseNotFound => "No published version was found.".to_string(),
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) => {
            format!("The downloaded file is not signed by GenieX Studio and was discarded ({e}).")
        }
        e => e.to_string(),
    }
}

/// The newer version, if there is one. Nothing is downloaded yet.
#[tauri::command]
pub async fn update_check(app: AppHandle, state: State<'_, AppState>) -> Result<Option<UpdateInfo>, String> {
    let updater = app.updater_builder().timeout(Duration::from_secs(20)).build().map_err(explain)?;
    let found = updater.check().await.map_err(explain)?;
    let info = found.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone().unwrap_or_default(),
    });
    *state.update.lock().await = found;
    Ok(info)
}

pub(crate) fn idle(state: &AppState) -> Result<(), String> {
    let chatting = !state.cancel.lock().unwrap().is_empty();
    if chatting || state.bench.try_lock().is_err() {
        return Err(BUSY.to_string());
    }
    Ok(())
}

/// Downloads the version found by `update_check`, checks its signature and starts the installer.
/// On success this never returns: the app closes and the installer opens the new version.
#[tauri::command]
pub async fn update_install(state: State<'_, AppState>, on_progress: Channel<InstallProgress>) -> Result<(), String> {
    idle(&state)?;
    // Shares the slot with the model downloads, so an update cannot cut one off.
    let guard = state.transfer.begin()?;
    let mut update = state.update.lock().await.clone().ok_or("Check for updates first.")?;
    // The timeout of the check would otherwise also end a slow download.
    update.timeout = None;

    let send = progress_sink(on_progress);
    let report = |stage: &str, downloaded: u64, total: Option<u64>| {
        send(InstallProgress { stage: stage.into(), downloaded, total, message: String::new() })
    };
    let mut done = 0u64;
    let download = update.download(
        |chunk, total| {
            done += chunk as u64;
            report("download", done, total);
        },
        || report("verify", 0, None),
    );
    let bytes = tokio::select! {
        r = download => r.map_err(explain)?,
        _ = guard.cancel.notified() => return Err("cancelled".to_string()),
    };

    idle(&state)?;
    report("install", 0, None);
    (state.log)("update", &format!("Installing version {}", update.version));
    // The installer ends this process at once, so the engines are stopped here.
    state.shutdown_engines().await;
    update.install(bytes).map_err(explain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_config_points_at_signed_releases() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &conf["plugins"]["updater"];
        assert!(updater["pubkey"].as_str().is_some_and(|k| k.len() > 100));
        assert!(updater["dangerousInsecureTransportProtocol"].is_null());
        for url in updater["endpoints"].as_array().unwrap() {
            assert!(url.as_str().unwrap().starts_with("https://github.com/umchanUmchan/GenieX/releases/"));
        }
        // Signing needs the private key, so only a release build turns it on.
        assert!(conf["bundle"]["createUpdaterArtifacts"].is_null());
        assert_eq!(conf["version"], env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn a_missing_release_is_explained() {
        assert_eq!(explain(Error::ReleaseNotFound), "No published version was found.");
    }
}
