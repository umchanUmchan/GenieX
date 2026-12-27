//! Tauri commands for the multimodal pipeline (M3): per-model input capabilities, the
//! whisper.cpp speech-to-text stage of the hybrid audio router, and screen capture.

use crate::commands_store::{progress_sink, CATALOG_JSON};
use crate::modelstore;
use crate::runtime::caps::{self, ModelCaps};
use crate::runtime::stt::{self, SttStatus};
use crate::runtime::InstallProgress;
use crate::{capture, AppState};
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

fn stt_runtime_dir(state: &AppState) -> PathBuf {
    state.x64.runtime_dir().join("whisper")
}

fn stt_models_dir(state: &AppState) -> PathBuf {
    state.x64.models_dir().join("stt")
}

/// What `model` accepts as input on `target`. Anything that cannot be determined is `None`.
pub async fn resolve_caps(state: &AppState, target: &str, model: &str) -> ModelCaps {
    let catalog_audio = caps::catalog_has_audio(CATALOG_JSON, model);
    match target {
        "x64" => match modelstore::resolve_gguf(state.x64.models_dir(), model) {
            Ok(path) => caps::caps_for_gguf(&path, catalog_audio),
            Err(_) => ModelCaps::unknown("model file not found on disk"),
        },
        "wos" => match state.local.list_models().await {
            Ok(rows) => caps::caps_for_geniex(&rows, model, catalog_audio),
            Err(e) => ModelCaps::unknown(&format!("`geniex list` failed: {e}")),
        },
        _ => ModelCaps::unknown("remote host: capabilities are not known"),
    }
}

#[tauri::command]
pub async fn model_capabilities(
    state: State<'_, AppState>,
    target: String,
    model: String,
) -> Result<ModelCaps, String> {
    Ok(resolve_caps(&state, &target, &model).await)
}

// ---- speech-to-text ---------------------------------------------------------

#[tauri::command]
pub fn stt_status(state: State<'_, AppState>) -> SttStatus {
    stt::status(&stt_runtime_dir(&state), &stt_models_dir(&state))
}

#[tauri::command]
pub async fn stt_download_runtime(
    state: State<'_, AppState>,
    on_progress: Channel<InstallProgress>,
) -> Result<String, String> {
    let guard = state.transfer.begin()?;
    let sink = progress_sink(on_progress);
    (state.log)("stt", "downloading whisper.cpp runtime");
    let result = stt::download_runtime(
        &stt_runtime_dir(&state),
        cfg!(target_arch = "aarch64"),
        &sink,
        guard.cancel.clone(),
    )
    .await;
    match &result {
        Ok(m) => (state.log)("stt", m),
        Err(e) => (state.log)("stt", &format!("runtime download failed: {e}")),
    }
    result
}

#[tauri::command]
pub async fn stt_import_zip(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let _guard = state.transfer.begin()?;
    let dir = stt_runtime_dir(&state);
    let dest = dir.clone();
    let n = tokio::task::spawn_blocking(move || stt::import_zip(Path::new(path.trim().trim_matches('"')), &dest))
        .await
        .map_err(|e| e.to_string())??;
    let msg = format!("Imported whisper.cpp ({n} files) into {}", dir.display());
    (state.log)("stt", &msg);
    Ok(msg)
}

#[tauri::command]
pub async fn stt_download_model(
    state: State<'_, AppState>,
    name: String,
    on_progress: Channel<InstallProgress>,
) -> Result<String, String> {
    let guard = state.transfer.begin()?;
    let sink = progress_sink(on_progress);
    (state.log)("stt", &format!("downloading whisper model {name}"));
    let result = stt::download_model(None, &stt_models_dir(&state), &name, &sink, guard.cancel.clone()).await;
    match &result {
        Ok(m) => (state.log)("stt", m),
        Err(e) => (state.log)("stt", &format!("model download failed: {e}")),
    }
    result
}

/// Stage 1 of the hybrid router: `audio` is a 16 kHz mono WAV Data URL.
#[tauri::command]
pub async fn stt_transcribe(
    state: State<'_, AppState>,
    audio: String,
    language: Option<String>,
    model: Option<String>,
) -> Result<String, String> {
    let wav = stt::wav_from_data_url(&audio)?;
    let models = stt::list_models(&stt_models_dir(&state));
    let picked = stt::pick_model(&models, model.as_deref())
        .ok_or("No whisper model is installed. Open Runtime Setup and download one.")?;
    let started = std::time::Instant::now();
    let text = stt::transcribe(
        &stt::exe_path(&stt_runtime_dir(&state)),
        Path::new(&picked.path),
        &wav,
        language.as_deref().unwrap_or("auto"),
    )
    .await?;
    (state.log)(
        "stt",
        &format!("transcribed {} KB of audio with ggml-{} in {} ms", wav.len() / 1024, picked.name, started.elapsed().as_millis()),
    );
    Ok(text)
}

// ---- screen capture ---------------------------------------------------------

/// Captures the primary display with the app window hidden, so it is not in its own screenshot.
#[tauri::command]
pub async fn capture_screen(app: AppHandle) -> Result<capture::Screenshot, String> {
    let window = app.get_webview_window("main");
    if let Some(w) = &window {
        let _ = w.hide();
    }
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    let result = tokio::task::spawn_blocking(capture::capture_primary)
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    if let Some(w) = &window {
        let _ = w.show();
        let _ = w.set_focus();
    }
    result
}
