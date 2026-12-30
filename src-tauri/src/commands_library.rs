//! Tauri commands for "내 문서", the search in all documents of the folders the user picked.

use crate::commands_store::progress_sink;
use crate::library::store::Query;
use crate::library::{embed, FolderProblem, Found, Status};
use crate::modelstore;
use crate::runtime::InstallProgress;
use crate::AppState;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{State, WebviewWindow};

#[tauri::command]
pub async fn library_status(state: State<'_, AppState>, look: bool) -> Result<Status, String> {
    if look {
        state.library.look_if_old();
    }
    let library = state.library.clone();
    tokio::task::spawn_blocking(move || library.status()).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    /// Null when the dialog was closed.
    path: Option<String>,
    problem: Option<FolderProblem>,
}

/// The folder comes from the dialog and never from the screen.
#[tauri::command]
pub async fn library_add_folder(state: State<'_, AppState>, window: WebviewWindow, title: String) -> Result<Added, String> {
    let Some(picked) = rfd::AsyncFileDialog::new().set_parent(&window).set_title(title).pick_folder().await else {
        return Ok(Added { path: None, problem: None });
    };
    let problem = state.library.add_folder(picked.path())?;
    Ok(Added { path: Some(picked.path().to_string_lossy().to_string()), problem })
}

#[tauri::command]
pub async fn library_remove_folder(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let library = state.library.clone();
    tokio::task::spawn_blocking(move || library.remove_folder(id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_pause_folder(state: State<'_, AppState>, id: i64, paused: bool) -> Result<(), String> {
    state.library.pause_folder(id, paused)
}

#[tauri::command]
pub async fn library_clear(state: State<'_, AppState>) -> Result<(), String> {
    let library = state.library.clone();
    tokio::task::spawn_blocking(move || library.clear()).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_retry(state: State<'_, AppState>) -> Result<(), String> {
    state.library.retry()
}

#[tauri::command]
pub async fn library_use_battery(state: State<'_, AppState>) -> Result<(), String> {
    state.library.use_battery();
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    question: String,
    words: String,
    before: String,
    /// Only in this file.
    path: Option<String>,
    limit: usize,
}

#[tauri::command]
pub async fn library_search(state: State<'_, AppState>, query: Question) -> Result<Found, String> {
    let Question { question, words, before, path, limit } = query;
    state.library.search(Query { question, words, before, path, limit: limit.min(50), vector: None }).await
}

#[tauri::command]
pub async fn library_model_download(state: State<'_, AppState>, on_progress: Channel<InstallProgress>) -> Result<(), String> {
    let guard = state.transfer.begin()?;
    let sink = progress_sink(on_progress);
    let embedder = state.library.embedder();
    let done = async {
        embedder.obtain_engine(&sink, guard.cancel.clone()).await?;
        modelstore::download_hf_file(modelstore::HF_BASE, embed::REPO, embed::FILE, embedder.model(), &sink, guard.cancel.clone()).await
    };
    let done = done.await;
    (state.log)("my-documents", &format!("search model download: {}", done.as_ref().err().map_or("done", |e| e)));
    state.library.retry()?;
    done
}

#[tauri::command]
pub async fn library_model_remove(state: State<'_, AppState>) -> Result<(), String> {
    let _closed = state.library.embedder().close().await;
    state.library.forget_model()
}
