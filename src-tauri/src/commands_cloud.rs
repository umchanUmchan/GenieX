//! Tauri commands for the AI Hub cloud bridge (M5): the API token vault, the user's own
//! Compile/Link jobs and downloads. Every network action starts from a button press.

use crate::commands_store::progress_sink;
use crate::runtime::aihub::{self, pyenv_dir};
use crate::runtime::aihub_cloud::{self, CloudJob, Downloaded};
use crate::runtime::InstallProgress;
use crate::storage::ConsentRow;
use crate::{vault, AppState};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenStatus {
    pub saved: bool,
    /// `…abcd`, never the token.
    pub hint: Option<String>,
    pub storage: &'static str,
}

fn token_status() -> Result<TokenStatus, String> {
    let token = vault::load_token()?;
    Ok(TokenStatus {
        saved: token.is_some(),
        hint: token.as_deref().map(vault::hint),
        storage: "Windows Credential Manager",
    })
}

#[tauri::command]
pub fn aihub_token_status() -> Result<TokenStatus, String> {
    token_status()
}

#[tauri::command]
pub fn aihub_token_save(state: State<'_, AppState>, token: String) -> Result<TokenStatus, String> {
    vault::save_token(&token)?;
    (state.log)("aihub", "API token saved to the Windows Credential Manager");
    token_status()
}

#[tauri::command]
pub fn aihub_token_clear(state: State<'_, AppState>) -> Result<TokenStatus, String> {
    vault::clear_token()?;
    (state.log)("aihub", "API token removed from the Windows Credential Manager");
    token_status()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub venv_ready: bool,
    pub client_ready: bool,
    pub token_saved: bool,
    pub token_hint: Option<String>,
}

#[tauri::command]
pub fn aihub_cloud_status() -> Result<CloudStatus, String> {
    let pyenv = pyenv_dir();
    let t = token_status()?;
    Ok(CloudStatus {
        venv_ready: aihub_cloud::python_exe(&pyenv).is_file(),
        client_ready: aihub_cloud::client_installed(&pyenv),
        token_saved: t.saved,
        token_hint: t.hint,
    })
}

fn require_token() -> Result<String, String> {
    vault::load_token()?.ok_or_else(|| "No AI Hub API token is saved yet.".to_string())
}

fn require_client() -> Result<(), String> {
    if aihub_cloud::client_installed(&pyenv_dir()) {
        Ok(())
    } else {
        Err("The qai-hub client is not installed yet: use \"Set up client\".".into())
    }
}

/// Creates the isolated venv (if needed) and installs the official `qai-hub` client.
#[tauri::command]
pub async fn aihub_cloud_setup(state: State<'_, AppState>, on_progress: Channel<InstallProgress>) -> Result<(), String> {
    let guard = state.transfer.begin()?;
    let log = state.log.clone();
    let sink = progress_sink(on_progress);
    let pyenv = pyenv_dir();
    let emit = |line: &str| {
        log("aihub", line);
        sink(InstallProgress { stage: "setup".into(), downloaded: 0, total: None, message: line.to_string() });
    };
    aihub::setup(&pyenv, guard.cancel.clone(), &emit).await?;
    aihub_cloud::install_client(&pyenv, guard.cancel.clone(), &emit).await?;
    (state.log)("aihub", "qai-hub client is ready");
    Ok(())
}

#[tauri::command]
pub async fn aihub_cloud_check(state: State<'_, AppState>) -> Result<usize, String> {
    require_client()?;
    let n = aihub_cloud::check(&pyenv_dir(), &require_token()?, &[]).await?;
    (state.log)("aihub", &format!("AI Hub connection OK ({n} devices visible)"));
    Ok(n)
}

#[tauri::command]
pub async fn aihub_jobs(state: State<'_, AppState>, limit: Option<u32>) -> Result<Vec<CloudJob>, String> {
    require_client()?;
    let jobs = aihub_cloud::list_jobs(&pyenv_dir(), &require_token()?, limit.unwrap_or(50).clamp(1, 200), &[]).await?;
    (state.log)("aihub", &format!("{} compile/link job(s) listed", jobs.len()));
    Ok(jobs)
}

/// Downloads a finished job's output into the bundles folder (never into the app database).
#[tauri::command]
pub async fn aihub_job_download(state: State<'_, AppState>, job_id: String) -> Result<Downloaded, String> {
    require_client()?;
    aihub_cloud::validate_job_id(&job_id)?;
    let guard = state.transfer.begin()?;
    let dir = aihub::bundles_dir().join("cloud").join(&job_id);
    (state.log)("aihub", &format!("downloading the output of job {job_id}"));
    let d = aihub_cloud::download_job(&pyenv_dir(), &require_token()?, &job_id, &dir, guard.cancel.clone(), &[]).await?;
    (state.log)("aihub", &format!("saved {} ({} bytes)", d.path, d.bytes));
    Ok(d)
}

// ---- model license consent ----------------------------------------------------------

#[tauri::command]
pub fn license_consent_get(state: State<'_, AppState>, model_id: String) -> Result<Option<ConsentRow>, String> {
    state.storage.get_consent(&model_id)
}

#[tauri::command]
pub fn license_consent_save(state: State<'_, AppState>, model_id: String, license: String) -> Result<(), String> {
    state.storage.save_consent(&model_id, &license)?;
    (state.log)("license", &format!("consent recorded for {model_id} ({license})"));
    Ok(())
}

#[tauri::command]
pub fn license_consent_list(state: State<'_, AppState>) -> Result<Vec<ConsentRow>, String> {
    state.storage.list_consents()
}

/// The only addresses the license dialog may open. Keeping this list closed means the
/// webview cannot make the app launch an arbitrary URL.
const LICENSE_URLS: [&str; 5] = [
    "https://www.llama.com/llama3_2/license/",
    "https://ai.google.dev/gemma/terms",
    "https://www.apache.org/licenses/LICENSE-2.0",
    "https://github.com/openai/whisper/blob/main/LICENSE",
    "https://opensource.org/license/mit",
];

fn license_url_allowed(url: &str) -> bool {
    LICENSE_URLS.contains(&url)
}

/// Opens a license text in the user's default browser (user-triggered from the consent dialog).
#[tauri::command]
pub fn open_license_url(url: String) -> Result<(), String> {
    if !license_url_allowed(&url) {
        return Err("That address is not one of the known license pages.".into());
    }
    // rundll32 takes the URL as a plain argument: no shell parses it.
    std::process::Command::new("rundll32")
        .arg("url.dll,FileProtocolHandler")
        .arg(&url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the browser: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_license_pages_can_be_opened() {
        for u in LICENSE_URLS {
            assert!(license_url_allowed(u));
        }
        assert!(!license_url_allowed("https://evil.example/license"));
        assert!(!license_url_allowed("file:///C:/Windows/System32/calc.exe"));
        assert!(!license_url_allowed("https://opensource.org/license/mit "));
        assert!(!license_url_allowed("calc.exe"));
        assert!(!license_url_allowed(""));
    }
}
