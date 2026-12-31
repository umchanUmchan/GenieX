//! Tauri commands for the AI Hub & Model Store (M2): catalog snapshot, GGUF
//! download/import/remove, `geniex` pull/remove/import-bundle, the AI Hub Python
//! bridge and one-click model load.

use crate::modelstore::{self, GgufModel};
use crate::runtime::aihub::{self, AiHubModel, BridgeStatus, PerfRow};
use crate::runtime::backend::{ChatRequest, InferenceBackend};
use crate::runtime::geniex_cli::{self, HubModel, PullSpec};
use crate::runtime::geniex_local::GeniexLocalAdapter;
use crate::runtime::InstallProgress;
use crate::{unless_cancelled, AppState};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::ipc::Channel;
use tauri::State;
use tokio::sync::Notify;

pub const CATALOG_JSON: &str = include_str!("../models.catalog.json");

/// One transfer (download, pull, import, pip install) runs at a time; this holds
/// the cancel handle of the active one.
pub struct TransferSlot(Mutex<Option<Arc<Notify>>>);

impl TransferSlot {
    pub fn new() -> Self {
        Self(Mutex::new(None))
    }

    pub(crate) fn begin(&self) -> Result<TransferGuard<'_>, String> {
        let mut slot = self.0.lock().unwrap();
        if slot.is_some() {
            return Err("Another download or install is already running. Wait for it or cancel it first.".to_string());
        }
        let cancel = Arc::new(Notify::new());
        *slot = Some(cancel.clone());
        Ok(TransferGuard { slot: self, cancel })
    }

    fn cancel(&self) {
        if let Some(n) = self.0.lock().unwrap().as_ref() {
            n.notify_one();
        }
    }
}

pub(crate) struct TransferGuard<'a> {
    slot: &'a TransferSlot,
    pub(crate) cancel: Arc<Notify>,
}

impl Drop for TransferGuard<'_> {
    fn drop(&mut self) {
        *self.slot.0.lock().unwrap() = None;
    }
}

pub(crate) fn progress_sink(ch: Channel<InstallProgress>) -> impl Fn(InstallProgress) + Send + Sync {
    move |p| {
        let _ = ch.send(p);
    }
}

fn geniex_exe() -> Result<PathBuf, String> {
    GeniexLocalAdapter::find_exe().ok_or_else(|| {
        "The geniex CLI was not found. It is available on Windows on Snapdragon: install GenieX and restart the app.".to_string()
    })
}

// ---- snapshot --------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreSnapshot {
    pub catalog: Value,
    /// `wos` on Windows on Snapdragon (aarch64), otherwise `x64`.
    pub platform: &'static str,
    pub models_dir: String,
    pub ggufs: Vec<GgufModel>,
    pub geniex_found: bool,
    /// Entries of `geniex list --format json`; `None` when the CLI is missing or failed.
    pub geniex_models: Option<Vec<Value>>,
    pub geniex_error: Option<String>,
}

pub fn catalog_value() -> Result<Value, String> {
    serde_json::from_str(CATALOG_JSON).map_err(|e| format!("models.catalog.json is invalid: {e}"))
}

/// Adds `installedQuants: [{quant, id}]` to every Hugging Face GGUF entry that is on disk.
pub fn with_installed_quants(mut catalog: Value, models_dir: &Path) -> Value {
    if let Some(entries) = catalog["entries"].as_array_mut() {
        for e in entries.iter_mut().filter(|e| e["source"] == "hf-gguf") {
            let repo = e["repo"].as_str().unwrap_or_default().to_string();
            let found: Vec<Value> = e["quants"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .filter_map(Value::as_str)
                .filter_map(|q| {
                    modelstore::find_hf_gguf(models_dir, &repo, q)
                        .map(|m| serde_json::json!({ "quant": q, "id": m.id }))
                })
                .collect();
            e["installedQuants"] = Value::Array(found);
        }
    }
    catalog
}

#[tauri::command]
pub async fn store_snapshot(state: State<'_, AppState>) -> Result<StoreSnapshot, String> {
    let exe = GeniexLocalAdapter::find_exe();
    let (geniex_models, geniex_error) = if exe.is_some() {
        match state.local.list_models().await {
            Ok(m) => (Some(m), None),
            Err(e) => (None, Some(e)),
        }
    } else {
        (None, None)
    };
    Ok(StoreSnapshot {
        catalog: with_installed_quants(catalog_value()?, state.x64.models_dir()),
        platform: if cfg!(target_arch = "aarch64") { "wos" } else { "x64" },
        models_dir: state.x64.models_dir().to_string_lossy().to_string(),
        ggufs: state.x64.list_ggufs(),
        geniex_found: exe.is_some(),
        geniex_models,
        geniex_error,
    })
}

#[tauri::command]
pub fn store_cancel_transfer(state: State<'_, AppState>) {
    state.transfer.cancel();
}

// ---- GGUF (x64 Compat Engine) ----------------------------------------------

#[tauri::command]
pub async fn store_download_gguf(
    state: State<'_, AppState>,
    repo: String,
    quant: String,
    mmproj: bool,
    on_progress: Channel<InstallProgress>,
) -> Result<String, String> {
    let guard = state.transfer.begin()?;
    let sink = progress_sink(on_progress);
    (state.log)("store", &format!("downloading {repo} ({quant})"));
    let result = modelstore::download_hf_gguf(
        modelstore::HF_BASE,
        state.x64.models_dir(),
        &repo,
        &quant,
        mmproj,
        &sink,
        guard.cancel.clone(),
    )
    .await;
    match &result {
        Ok(id) => (state.log)("store", &format!("downloaded {id}")),
        Err(e) => (state.log)("store", &format!("download failed: {e}")),
    }
    result
}

#[tauri::command]
pub async fn store_import_gguf(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let _guard = state.transfer.begin()?;
    let dir = state.x64.models_dir().to_path_buf();
    // Copying gigabytes on the main thread would freeze the window.
    let id = tokio::task::spawn_blocking(move || modelstore::import_gguf(&dir, Path::new(path.trim().trim_matches('"'))))
        .await
        .map_err(|e| e.to_string())??;
    (state.log)("store", &format!("imported {id}"));
    Ok(id)
}

#[tauri::command]
pub fn store_remove_gguf(state: State<'_, AppState>, id: String) -> Result<(), String> {
    modelstore::remove_gguf(state.x64.models_dir(), &id)?;
    (state.log)("store", &format!("removed {id}"));
    Ok(())
}

// ---- geniex CLI (Windows on Snapdragon) ------------------------------------

fn line_logger(state: &AppState, sink: impl Fn(InstallProgress) + Send + Sync + 'static) -> impl FnMut(&str, Option<u8>) + Send {
    let log = state.log.clone();
    let mut last_logged: i16 = -100;
    move |line: &str, pct: Option<u8>| {
        match pct {
            Some(p) => {
                if (p as i16 - last_logged) >= 10 || p == 100 {
                    last_logged = p as i16;
                    log("geniex", line);
                }
            }
            None => log("geniex", line),
        }
        sink(InstallProgress {
            stage: "pull".into(),
            downloaded: pct.unwrap_or(0) as u64,
            total: pct.map(|_| 100),
            message: line.to_string(),
        });
    }
}

#[tauri::command]
pub async fn geniex_pull(
    state: State<'_, AppState>,
    name: String,
    precision: Option<String>,
    on_progress: Channel<InstallProgress>,
) -> Result<(), String> {
    let exe = geniex_exe()?;
    let guard = state.transfer.begin()?;
    let on_line = line_logger(&state, progress_sink(on_progress));
    let spec = PullSpec { name, precision, ..Default::default() };
    geniex_cli::pull(&exe, &spec, guard.cancel.clone(), on_line).await
}

/// Imports an extracted AI Hub bundle folder or `.zip` as `local/<name>` (no network).
#[tauri::command]
pub async fn geniex_import_bundle(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
    model_type: Option<String>,
    on_progress: Channel<InstallProgress>,
) -> Result<String, String> {
    let exe = geniex_exe()?;
    let path = PathBuf::from(path.trim().trim_matches('"'));
    geniex_cli::validate_bundle(&path)?;
    let model_name = match name.filter(|n| !n.trim().is_empty()) {
        Some(n) => format!("local/{}", n.trim().trim_start_matches("local/")),
        None => geniex_cli::local_model_name(&path)?,
    };
    let guard = state.transfer.begin()?;
    let on_line = line_logger(&state, progress_sink(on_progress));
    let spec = PullSpec { name: model_name.clone(), local_path: Some(path), model_type, ..Default::default() };
    geniex_cli::pull(&exe, &spec, guard.cancel.clone(), on_line).await?;
    Ok(model_name)
}

#[tauri::command]
pub async fn geniex_remove(state: State<'_, AppState>, name: String) -> Result<(), String> {
    let exe = geniex_exe()?;
    geniex_cli::remove(&exe, &name).await?;
    (state.log)("geniex", &format!("removed {name}"));
    Ok(())
}

#[tauri::command]
pub async fn geniex_hub_list(all: bool) -> Result<Vec<HubModel>, String> {
    geniex_cli::hub_list(&geniex_exe()?, all).await
}

// ---- AI Hub bridge ---------------------------------------------------------

/// AI Hub chipset id matching this PC's CPU (falls back to Snapdragon X Elite).
#[tauri::command]
pub fn aihub_default_chipset(cpu_brand: String) -> String {
    aihub::default_chipset(&cpu_brand)
}

#[tauri::command]
pub async fn aihub_status() -> BridgeStatus {
    aihub::status(&aihub::pyenv_dir()).await
}

#[tauri::command]
pub async fn aihub_setup(state: State<'_, AppState>, on_progress: Channel<InstallProgress>) -> Result<(), String> {
    let guard = state.transfer.begin()?;
    let log = state.log.clone();
    let sink = progress_sink(on_progress);
    aihub::setup(&aihub::pyenv_dir(), guard.cancel.clone(), |line| {
        log("aihub", line);
        sink(InstallProgress { stage: "setup".into(), downloaded: 0, total: None, message: line.to_string() });
    })
    .await?;
    (state.log)("aihub", "qai_hub_models_cli is ready");
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHubCatalog {
    pub models: Vec<AiHubModel>,
    /// `live` (just fetched) or `cache` (last successful fetch).
    pub source: &'static str,
    pub error: Option<String>,
}

fn catalog_cache_path() -> PathBuf {
    crate::hardware::default_data_dir().join("aihub-catalog.json")
}

#[tauri::command]
pub async fn aihub_catalog() -> Result<AiHubCatalog, String> {
    let cli = aihub::cli_exe(&aihub::pyenv_dir());
    let cached = || std::fs::read_to_string(catalog_cache_path()).ok().and_then(|t| aihub::parse_catalog(&t).ok());
    if !cli.is_file() {
        return match cached() {
            Some(models) => Ok(AiHubCatalog { models, source: "cache", error: Some("AI Hub bridge is not installed".into()) }),
            None => Err("The AI Hub bridge is not installed. Set it up from the AI Hub tab.".into()),
        };
    }
    match aihub::fetch_catalog(&cli, aihub::GENIEX_RUNTIME).await {
        Ok(models) => {
            if let Ok(text) = serde_json::to_string(&models_to_cache(&models)) {
                let _ = std::fs::write(catalog_cache_path(), text);
            }
            Ok(AiHubCatalog { models, source: "live", error: None })
        }
        Err(e) => match cached() {
            Some(models) => Ok(AiHubCatalog { models, source: "cache", error: Some(e) }),
            None => Err(e),
        },
    }
}

/// Cache in the same shape the CLI prints so `parse_catalog` can read it back.
fn models_to_cache(models: &[AiHubModel]) -> Value {
    Value::Array(
        models
            .iter()
            .map(|m| {
                let mut tags = vec!["MODEL_TAG_GENERATIVE_AI"];
                if m.llm {
                    tags.push("MODEL_TAG_LLM");
                }
                if m.vlm {
                    tags.push("MODEL_TAG_VLM");
                }
                serde_json::json!({
                    "id": m.id,
                    "display_name": m.display_name,
                    "is_quantized": m.quantized,
                    "supported_chipsets": m.chipsets,
                    "tags": tags,
                })
            })
            .collect(),
    )
}

#[tauri::command]
pub async fn aihub_perf(model: String, chipset: String) -> Result<Vec<PerfRow>, String> {
    let cli = aihub::cli_exe(&aihub::pyenv_dir());
    if !cli.is_file() {
        return Err("The AI Hub bridge is not installed".into());
    }
    aihub::fetch_perf(&cli, &model, &chipset).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHubInstallResult {
    pub bundle_path: String,
    /// `local/<name>` when the bundle was imported into GenieX.
    pub imported_as: Option<String>,
}

/// Downloads the NPU bundle for `model` and, when the `geniex` CLI is present,
/// imports it offline. On a PC without GenieX the bundle stays in the bundles
/// folder, ready to copy to a Snapdragon device (offline demo).
#[tauri::command]
pub async fn aihub_install(
    state: State<'_, AppState>,
    model: String,
    chipset: String,
    precision: Option<String>,
    on_progress: Channel<InstallProgress>,
) -> Result<AiHubInstallResult, String> {
    let cli = aihub::cli_exe(&aihub::pyenv_dir());
    if !cli.is_file() {
        return Err("The AI Hub bridge is not installed".into());
    }
    let guard = state.transfer.begin()?;
    let log = state.log.clone();
    let sink = Arc::new(progress_sink(on_progress));
    let sink2 = sink.clone();
    let out_dir = aihub::bundles_dir().join(&chipset);

    let bundle = aihub::fetch_bundle(&cli, &model, &chipset, precision.as_deref(), &out_dir, guard.cancel.clone(), |line| {
        log("aihub", line);
        sink2(InstallProgress { stage: "download".into(), downloaded: 0, total: None, message: line.to_string() });
    })
    .await?;

    let imported_as = match GeniexLocalAdapter::find_exe() {
        Some(exe) if geniex_cli::validate_bundle(&bundle).is_ok() => {
            let name = geniex_cli::local_model_name(&bundle)?;
            let spec = PullSpec { name: name.clone(), local_path: Some(bundle.clone()), ..Default::default() };
            let sink3 = sink.clone();
            let log2 = state.log.clone();
            geniex_cli::pull(&exe, &spec, guard.cancel.clone(), move |line, pct| {
                log2("geniex", line);
                sink3(InstallProgress {
                    stage: "pull".into(),
                    downloaded: pct.unwrap_or(0) as u64,
                    total: pct.map(|_| 100),
                    message: line.to_string(),
                });
            })
            .await?;
            Some(name)
        }
        _ => None,
    };
    Ok(AiHubInstallResult { bundle_path: bundle.to_string_lossy().to_string(), imported_as })
}

/// Native file/folder picker. `mode` is `file` or `folder`; `extensions` filters files (no dots).
#[tauri::command]
pub async fn pick_path(mode: String, title: String, extensions: Vec<String>) -> Result<Option<String>, String> {
    let mut dialog = rfd::AsyncFileDialog::new().set_title(&title);
    if mode == "file" && !extensions.is_empty() {
        let exts: Vec<&str> = extensions.iter().map(String::as_str).collect();
        dialog = dialog.add_filter("Supported files", &exts);
    }
    let picked = match mode.as_str() {
        "file" => dialog.pick_file().await,
        "folder" => dialog.pick_folder().await,
        other => return Err(format!("unknown picker mode \"{other}\"")),
    };
    Ok(picked.map(|h| h.path().to_string_lossy().to_string()))
}

#[tauri::command]
pub fn open_bundles_dir() -> Result<(), String> {
    let dir = aihub::bundles_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer").arg(&dir).spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ---- one-click load ----------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadInfo {
    pub badge: String,
    pub load_ms: u64,
}

/// Warms the engine with `request.model`: x64 starts (or gracefully restarts)
/// llama-server on the GGUF; GenieX Local issues the `messages: []` warm-up call.
#[tauri::command]
pub async fn load_model(state: State<'_, AppState>, target: String, request: ChatRequest) -> Result<LoadInfo, String> {
    if !state.cancel.lock().unwrap().is_empty() {
        return Err("A response is being generated. Stop it before loading another model.".into());
    }
    let backend: Arc<dyn InferenceBackend> = match target.as_str() {
        "x64" => state.x64.clone(),
        "wos" => state.local.clone(),
        "remote" => state.remote.clone(),
        other => return Err(format!("unknown target \"{other}\"")),
    };
    let started = Instant::now();
    // An engine that hangs answers after ten minutes at the earliest, so Stop has to work here.
    unless_cancelled(&state.stop_loads, backend.ensure_ready(&request)).await.ok_or("cancelled")??;
    Ok(LoadInfo { badge: backend.badge(&request), load_ms: started.elapsed().as_millis() as u64 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_catalog_is_well_formed() {
        let v = catalog_value().unwrap();
        let entries = v["entries"].as_array().unwrap();
        assert!(entries.len() >= 10);
        let mut ids = std::collections::HashSet::new();
        for e in entries {
            let id = e["id"].as_str().unwrap();
            assert!(ids.insert(id.to_string()), "duplicate id {id}");
            assert!(e["name"].as_str().is_some_and(|s| !s.is_empty()), "{id}: name");
            assert!(matches!(e["kind"].as_str(), Some("llm" | "vlm")), "{id}: kind");
            match e["source"].as_str() {
                Some("aihub") => {
                    assert!(e["pullName"].as_str().is_some(), "{id}: pullName");
                    let aid = e["aihubId"].as_str().unwrap();
                    aihub::validate_model_id(aid).unwrap();
                    assert!(geniex_cli::pull_args(&PullSpec { name: e["pullName"].as_str().unwrap().into(), ..Default::default() }).is_ok());
                }
                Some("hf-gguf") => {
                    modelstore::validate_repo(e["repo"].as_str().unwrap()).unwrap();
                    let quants: Vec<&str> = e["quants"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
                    assert!(quants.contains(&e["defaultQuant"].as_str().unwrap()), "{id}: defaultQuant");
                    if e["kind"] == "vlm" {
                        assert_eq!(e["mmproj"], true, "{id}: vlm needs mmproj");
                    }
                }
                other => panic!("{id}: unknown source {other:?}"),
            }
        }
    }

    #[test]
    fn marks_downloaded_quants_in_the_catalog() {
        let dir = std::env::temp_dir().join(format!("geniex-studio-cat-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = dir.join("unsloth__Qwen3-4B-GGUF");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(repo.join("Qwen3-4B-Q4_0.gguf"), b"GGUFxxxx").unwrap();
        let cat = with_installed_quants(catalog_value().unwrap(), &dir);
        let e = cat["entries"].as_array().unwrap().iter().find(|e| e["repo"] == "unsloth/Qwen3-4B-GGUF").unwrap();
        assert_eq!(e["installedQuants"].as_array().unwrap().len(), 1);
        assert_eq!(e["installedQuants"][0]["quant"], "Q4_0");
        assert_eq!(e["installedQuants"][0]["id"], "local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf");
        let other = cat["entries"].as_array().unwrap().iter().find(|e| e["repo"] == "unsloth/Qwen3-8B-GGUF").unwrap();
        assert!(other["installedQuants"].as_array().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn transfer_slot_allows_one_at_a_time_and_cancels() {
        let slot = TransferSlot::new();
        let g = slot.begin().unwrap();
        assert!(slot.begin().is_err());
        slot.cancel();
        drop(g);
        assert!(slot.begin().is_ok());
    }

    #[test]
    fn catalog_cache_roundtrips() {
        let m = vec![AiHubModel {
            id: "qwen3_4b".into(),
            display_name: "Qwen3-4B".into(),
            llm: true,
            vlm: false,
            quantized: true,
            chipsets: vec!["qualcomm-snapdragon-x-elite".into()],
        }];
        let text = models_to_cache(&m).to_string();
        assert_eq!(aihub::parse_catalog(&text).unwrap(), m);
    }
}
