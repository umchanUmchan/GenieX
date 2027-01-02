mod bench;
mod capture;
mod commands_cloud;
mod commands_convert;
mod commands_docs;
mod commands_engine;
mod commands_library;
mod commands_media;
mod commands_perf;
mod commands_store;
mod commands_update;
pub mod docs;
mod hardware;
pub mod library;
mod modelstore;
mod runtime;
mod telemetry;
mod vault;
mod storage;

use hardware::{probe_hardware, HardwareInfo};
use library::{embed::Engine, Library};
use runtime::backend::{ChatRequest, InferenceBackend, LogSink};
use runtime::geniex_local::GeniexLocalAdapter;
use runtime::geniex_mock::{default_catalog, stream_mock_response};
use runtime::geniex_remote::{GeniexRemoteAdapter, RemoteInfo};
use runtime::remote_host::{self, RemoteHost};
use modelstore::GgufModel;
use runtime::x64_compat::X64CompatAdapter;
use runtime::InstallProgress;
use runtime::{ModelCatalogEntry, StreamChunk};
use serde::Serialize;
use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::time::Duration;
use storage::{MessageRow, SessionRow, Storage};
use tauri::ipc::Channel;
use tauri::{Emitter, Manager, State};
use tokio::sync::Notify;

struct AppState {
    x64: Arc<X64CompatAdapter>,
    local: Arc<GeniexLocalAdapter>,
    remote: Arc<GeniexRemoteAdapter>,
    remote_host: tokio::sync::Mutex<Option<RemoteHost>>,
    storage: Storage,
    library: Arc<Library>,
    /// One entry per in-flight chat stream (the Arena runs two at once); Stop cancels all of them.
    cancel: std::sync::Mutex<Vec<(u64, Arc<Notify>)>>,
    /// Wakes the model loads that Stop has to end. Only waiters hear it: it is never kept for later.
    stop_loads: Notify,
    transfer: commands_store::TransferSlot,
    telemetry: tokio::sync::Mutex<commands_perf::TelemetryState>,
    /// Held while a benchmark runs.
    bench: tokio::sync::Mutex<()>,
    /// The newer version found by the last check.
    update: tokio::sync::Mutex<Option<tauri_plugin_updater::Update>>,
    log: LogSink,
}

impl AppState {
    /// A reply is being written or a benchmark measured, and nothing should slow that down.
    fn is_working(&self) -> bool {
        !self.cancel.lock().unwrap().is_empty() || self.bench.try_lock().is_err()
    }

    /// Graceful stop of everything the app started; the kill-on-close Job Object is the safety net.
    async fn shutdown_engines(&self) {
        let shutdown = async {
            tokio::join!(self.x64.shutdown(), self.local.shutdown(), self.library.embedder().close(), async {
                if let Some(mut h) = self.remote_host.lock().await.take() {
                    h.stop();
                }
            });
        };
        // A model load holds an engine lock for minutes. Give up quickly instead of lingering
        // without a window: the Job Object kills the children on exit.
        let _ = tokio::time::timeout(Duration::from_secs(3), shutdown).await;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct X64Status {
    ready: bool,
    runtime_dir: String,
    models_dir: String,
    ggufs: Vec<GgufModel>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GeniexStatus {
    detected: bool,
    path: Option<String>,
    serving: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostStatus {
    active: bool,
    port: Option<u16>,
    pin: Option<String>,
    addresses: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeStatus {
    x64: X64Status,
    geniex: GeniexStatus,
    remote: RemoteInfo,
    remote_host: HostStatus,
}

fn lan_addresses() -> Vec<String> {
    let nets = sysinfo::Networks::new_with_refreshed_list();
    let mut out = Vec::new();
    for (_, data) in nets.iter() {
        for ip in data.ip_networks() {
            if let IpAddr::V4(v4) = ip.addr {
                if !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified() {
                    out.push(v4.to_string());
                }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

fn error_chunk(badge: &str, message: String) -> StreamChunk {
    StreamChunk {
        done: true,
        engine_badge: badge.to_string(),
        error: Some(message),
        ..Default::default()
    }
}

// ---- hardware / catalog ----------------------------------------------------

#[tauri::command]
fn get_hardware_info() -> HardwareInfo {
    probe_hardware()
}

#[tauri::command]
async fn list_models(state: State<'_, AppState>) -> Result<Vec<ModelCatalogEntry>, String> {
    let mut models: Vec<ModelCatalogEntry> = state
        .x64
        .list_ggufs()
        .into_iter()
        .map(|g| ModelCatalogEntry {
            id: g.id,
            display_name: g.file_name.trim_end_matches(".gguf").to_string(),
            category: "local".to_string(),
            lane: "llama_cpp / x64".to_string(),
            capabilities: vec!["GGUF".to_string(), "Text".to_string()],
            est_ram_gb: g.size_gb as f32,
            installed: true,
        })
        .collect();
    models.extend(default_catalog());
    Ok(models)
}

// ---- chat ------------------------------------------------------------------

/// Runs `work` until it finishes or Stop is pressed (`None`, and `work` is dropped).
/// A Stop that arrives as `work` finishes is kept by `Notify` for the next waiter.
async fn unless_cancelled<T>(cancel: &Notify, work: impl std::future::Future<Output = T>) -> Option<T> {
    tokio::select! {
        biased;
        _ = cancel.notified() => None,
        out = work => Some(out),
    }
}

#[tauri::command]
async fn stream_chat_mock(
    target: String,
    model_id: String,
    prompt: String,
    has_image: bool,
    has_audio: bool,
    on_chunk: Channel<StreamChunk>,
) -> Result<(), String> {
    stream_mock_response(&target, &model_id, &prompt, has_image, has_audio, on_chunk).await
}

/// Streams a completion from the backend chosen by `target` ("x64" | "wos" | "remote").
/// Runtime errors are delivered as a terminal chunk with `error` set, so the UI has a
/// single code path for both success and failure.
#[tauri::command]
async fn stream_chat(
    state: State<'_, AppState>,
    target: String,
    request: ChatRequest,
    on_chunk: Channel<StreamChunk>,
) -> Result<(), String> {
    let backend: Arc<dyn InferenceBackend> = match target.as_str() {
        "x64" => state.x64.clone(),
        "wos" => state.local.clone(),
        "remote" => state.remote.clone(),
        other => return Err(format!("unknown target \"{other}\"")),
    };
    let badge = backend.badge(&request);

    let cancel = Arc::new(Notify::new());
    let cancel_id: u64 = rand::random();
    state.cancel.lock().unwrap().push((cancel_id, cancel.clone()));

    let result = async {
        let load = async {
            // Refuse attachments the model would silently drop (or fail on) before any server starts.
            if request.image_count() > 0 || !request.audios.is_empty() {
                let caps = commands_media::resolve_caps(&state, &target, &request.model).await;
                runtime::caps::check_inputs(&caps, request.image_count(), request.audios.len())?;
            }
            backend.ensure_ready(&request).await
        };
        // Loading can take minutes, so Stop has to work here too.
        match unless_cancelled(&cancel, load).await {
            Some(loaded) => loaded?,
            None => {
                let stopped = StreamChunk { done: true, engine_badge: badge.clone(), ..Default::default() };
                return on_chunk.send(stopped).map_err(|e| e.to_string());
            }
        }
        let mut sink = |c: StreamChunk| on_chunk.send(c).map_err(|e| e.to_string());
        backend.stream_chat(&request, &mut sink, cancel).await
    }
    .await;

    state.cancel.lock().unwrap().retain(|(id, _)| *id != cancel_id);

    if let Err(message) = result {
        on_chunk.send(error_chunk(&badge, message)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Lets the engine read the finished exchange (`request.history`) before the next question.
/// Only the x64 engine does this.
#[tauri::command]
async fn read_ahead(state: State<'_, AppState>, target: String, request: ChatRequest) -> Result<(), String> {
    if target == "x64" {
        state.x64.read_ahead(&request, || !state.cancel.lock().unwrap().is_empty()).await;
    }
    Ok(())
}

#[tauri::command]
fn cancel_chat(state: State<'_, AppState>) {
    for (_, n) in state.cancel.lock().unwrap().iter() {
        n.notify_one();
    }
    state.stop_loads.notify_waiters();
}

// ---- runtime setup / status -----------------------------------------------

#[tauri::command]
async fn runtime_status(state: State<'_, AppState>) -> Result<RuntimeStatus, String> {
    let geniex_path = GeniexLocalAdapter::find_exe();
    let serving = if geniex_path.is_some() {
        state.local.server_alive().await
    } else {
        false
    };
    let host = state.remote_host.lock().await;
    let remote_host = match host.as_ref() {
        Some(h) => HostStatus {
            active: true,
            port: Some(h.port),
            pin: Some(h.pin.clone()),
            addresses: lan_addresses(),
        },
        None => HostStatus {
            active: false,
            port: None,
            pin: None,
            addresses: Vec::new(),
        },
    };
    Ok(RuntimeStatus {
        x64: X64Status {
            ready: state.x64.runtime_ready(),
            runtime_dir: state.x64.runtime_dir().to_string_lossy().to_string(),
            models_dir: state.x64.models_dir().to_string_lossy().to_string(),
            ggufs: state.x64.list_ggufs(),
        },
        geniex: GeniexStatus {
            detected: geniex_path.is_some(),
            path: geniex_path.map(|p| p.to_string_lossy().to_string()),
            serving,
        },
        remote: state.remote.info().await,
        remote_host,
    })
}

#[tauri::command]
async fn x64_import_zip(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let _closed = state.library.embedder().close().await;
    state.x64.import_zip(path.trim().trim_matches('"')).await
}

#[tauri::command]
async fn x64_download_runtime(
    state: State<'_, AppState>,
    on_progress: Channel<InstallProgress>,
) -> Result<String, String> {
    let report = move |p: InstallProgress| {
        let _ = on_progress.send(p);
    };
    let _closed = state.library.embedder().close().await;
    state.x64.download_latest(&report).await
}

#[tauri::command]
fn open_models_dir(state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.x64.models_dir();
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    std::process::Command::new("explorer")
        .arg(dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn geniex_list_models(state: State<'_, AppState>) -> Result<Vec<Value>, String> {
    state.local.list_models().await
}

#[tauri::command]
async fn geniex_status(state: State<'_, AppState>) -> Result<Value, String> {
    state.local.status().await
}

// ---- remote ----------------------------------------------------------------

#[tauri::command]
async fn remote_connect(
    state: State<'_, AppState>,
    url: String,
    pin: String,
) -> Result<RemoteInfo, String> {
    state.remote.connect(&url, &pin).await
}

#[tauri::command]
async fn remote_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    state.remote.disconnect().await;
    Ok(())
}

#[tauri::command]
async fn remote_host_start(
    state: State<'_, AppState>,
    port: Option<u16>,
) -> Result<HostStatus, String> {
    let mut slot = state.remote_host.lock().await;
    if slot.is_some() {
        return Err("Remote Host Mode is already running".to_string());
    }
    state.local.ensure_server().await?;
    let host = remote_host::start(
        IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        port.unwrap_or(18182),
        format!("http://127.0.0.1:{}", runtime::geniex_local::GENIEX_PORT),
    )
    .await?;
    let status = HostStatus {
        active: true,
        port: Some(host.port),
        pin: Some(host.pin.clone()),
        addresses: lan_addresses(),
    };
    *slot = Some(host);
    Ok(status)
}

#[tauri::command]
async fn remote_host_stop(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(mut h) = state.remote_host.lock().await.take() {
        h.stop();
    }
    Ok(())
}

// ---- persistence -----------------------------------------------------------

#[tauri::command]
fn db_list_sessions(state: State<'_, AppState>) -> Result<Vec<SessionRow>, String> {
    state.storage.list_sessions()
}

#[tauri::command]
fn db_create_session(
    state: State<'_, AppState>,
    id: String,
    title: String,
    model_id: String,
    target: String,
) -> Result<(), String> {
    state.storage.create_session(&id, &title, &model_id, &target)
}

#[tauri::command]
fn db_rename_session(state: State<'_, AppState>, id: String, title: String) -> Result<(), String> {
    state.storage.rename_session(&id, &title)
}

#[tauri::command]
fn db_delete_session(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.storage.delete_session(&id)
}

#[tauri::command]
fn db_load_messages(state: State<'_, AppState>, session_id: String) -> Result<Vec<MessageRow>, String> {
    state.storage.load_messages(&session_id)
}

#[tauri::command]
fn db_save_message(state: State<'_, AppState>, message: MessageRow) -> Result<(), String> {
    state.storage.save_message(&message)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let handle = app.handle().clone();
            let log: LogSink = Arc::new(move |source, message| {
                let _ = handle.emit("runtime-log", json!({ "source": source, "message": message }));
            });

            let db_path = hardware::default_data_dir().join("studio.db");
            let storage = Storage::open(&db_path)?;
            log("storage", &format!("SQLite ready at {}", db_path.display()));

            let library = Arc::new(Library::open(
                &hardware::default_data_dir().join("search"),
                if cfg!(target_arch = "aarch64") {
                    Engine::Own(hardware::default_data_dir().join("search").join("engine"))
                } else {
                    Engine::OfChats(hardware::default_runtime_dir())
                },
                std::env::current_exe()?,
                log.clone(),
            )?);

            let local = Arc::new(GeniexLocalAdapter::new(log.clone()));
            local.load_advanced(runtime::advanced::load(&runtime::advanced::settings_path()));
            // Job downloads keep the AI Hub token in a temp folder, which survives a killed app.
            std::thread::spawn(runtime::aihub_cloud::sweep_stale_homes);
            app.manage(AppState {
                x64: Arc::new(X64CompatAdapter::new(log.clone())),
                local,
                remote: Arc::new(GeniexRemoteAdapter::new(log.clone())),
                remote_host: tokio::sync::Mutex::new(None),
                storage,
                library: library.clone(),
                cancel: std::sync::Mutex::new(Vec::new()),
                stop_loads: Notify::new(),
                transfer: commands_store::TransferSlot::new(),
                telemetry: tokio::sync::Mutex::new(commands_perf::TelemetryState::new()),
                bench: tokio::sync::Mutex::new(()),
                update: tokio::sync::Mutex::new(None),
                log,
            });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(library.run(Arc::new(move || handle.state::<AppState>().is_working())));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_hardware_info,
            list_models,
            stream_chat_mock,
            stream_chat,
            read_ahead,
            commands_update::update_check,
            commands_update::update_install,
            commands_engine::engine_versions,
            commands_engine::geniex_update,
            commands_media::model_capabilities,
            commands_media::stt_status,
            commands_media::stt_download_runtime,
            commands_media::stt_import_zip,
            commands_media::stt_download_model,
            commands_media::stt_transcribe,
            commands_media::capture_screen,
            commands_perf::telemetry_sample,
            commands_perf::usage_totals,
            commands_perf::run_save,
            commands_perf::run_list,
            commands_perf::run_delete,
            commands_perf::save_text_file,
            commands_perf::bench_status,
            commands_perf::bench_run_llama,
            commands_perf::bench_run_geniex,
            commands_perf::bench_download_geniex,
            commands_perf::bench_import_geniex_zip,
            commands_perf::advanced_get,
            commands_perf::advanced_set,
            commands_cloud::aihub_token_status,
            commands_cloud::aihub_token_save,
            commands_cloud::aihub_token_clear,
            commands_cloud::aihub_cloud_status,
            commands_cloud::aihub_cloud_setup,
            commands_cloud::aihub_cloud_check,
            commands_cloud::aihub_jobs,
            commands_cloud::aihub_job_download,
            commands_cloud::aihub_job_detail,
            commands_cloud::aihub_devices,
            commands_cloud::aihub_model_inspect,
            commands_cloud::aihub_convert,
            commands_cloud::aihub_link,
            commands_cloud::license_consent_get,
            commands_cloud::license_consent_save,
            commands_cloud::license_consent_list,
            cancel_chat,
            runtime_status,
            x64_import_zip,
            x64_download_runtime,
            open_models_dir,
            geniex_list_models,
            geniex_status,
            remote_connect,
            remote_disconnect,
            remote_host_start,
            remote_host_stop,
            db_list_sessions,
            db_create_session,
            db_rename_session,
            db_delete_session,
            db_load_messages,
            db_save_message,
            commands_docs::document_pick,
            commands_docs::document_read_path,
            commands_docs::document_read_bytes,
            commands_docs::document_open,
            commands_docs::document_save_word,
            commands_library::library_status,
            commands_library::library_add_folder,
            commands_library::library_remove_folder,
            commands_library::library_pause_folder,
            commands_library::library_clear,
            commands_library::library_retry,
            commands_library::library_use_battery,
            commands_library::library_search,
            commands_library::library_model_download,
            commands_library::library_model_remove,
            commands_store::store_snapshot,
            commands_store::store_cancel_transfer,
            commands_convert::gguf_tool_status,
            commands_convert::gguf_tool_remove,
            commands_convert::gguf_inspect,
            commands_convert::gguf_convert,
            commands_store::store_download_gguf,
            commands_store::store_import_gguf,
            commands_store::store_remove_gguf,
            commands_store::geniex_pull,
            commands_store::geniex_import_bundle,
            commands_store::geniex_remove,
            commands_store::geniex_hub_list,
            commands_store::aihub_default_chipset,
            commands_store::aihub_status,
            commands_store::aihub_setup,
            commands_store::aihub_catalog,
            commands_store::aihub_perf,
            commands_store::aihub_install,
            commands_store::open_bundles_dir,
            commands_cloud::open_license_url,
            commands_cloud::open_aihub_account,
            commands_store::pick_path,
            commands_store::load_model,
        ])
        .build(tauri::generate_context!())
        .expect("error while building GenieX Studio");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<AppState>() {
                tauri::async_runtime::block_on(state.shutdown_engines());
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stop_interrupts_a_load_and_is_never_lost() {
        let cancel = Notify::new();
        // Pressed during the load.
        cancel.notify_one();
        assert_eq!(unless_cancelled(&cancel, std::future::pending::<()>()).await, None);
        // Pressed just as the load finishes: the stream that follows still sees it.
        assert_eq!(unless_cancelled(&cancel, async { cancel.notify_one() }).await, Some(()));
        tokio::time::timeout(Duration::from_secs(1), cancel.notified()).await.expect("Stop was lost");
    }
}
