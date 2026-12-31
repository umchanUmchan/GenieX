//! Tauri commands for M4: the telemetry HUD, A/B arena + benchmark history, bench tools,
//! report export and the power-user `geniex serve` options.

use crate::bench::{self, BenchCell, MatrixRow};
use crate::commands_store::progress_sink;
use crate::modelstore;
use crate::runtime::advanced::{self, AdvancedOptions};
use crate::runtime::device::ComputeDevice;
use crate::runtime::geniex_local::GeniexLocalAdapter;
use crate::runtime::proc::local_client;
use crate::runtime::InstallProgress;
use crate::storage::RunRow;
use crate::telemetry::{self, pdh, EngineCounters, EngineProcess, TelemetrySample};
use crate::{hardware, AppState};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;
use sysinfo::{Pid, ProcessesToUpdate, System};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

// ---- telemetry --------------------------------------------------------------------

pub struct TelemetryState {
    sys: System,
    util: pdh::UtilQueries,
    prev: Option<(String, EngineCounters)>,
    /// False until the first CPU reading has been taken.
    cpu_primed: bool,
    /// The engine whose CPU use has been read before.
    cpu_primed_engine: Option<u32>,
}

impl TelemetryState {
    pub fn new() -> Self {
        Self { sys: System::new(), util: pdh::UtilQueries::open(), prev: None, cpu_primed: false, cpu_primed_engine: None }
    }
}

async fn get_text(url: &str) -> Option<String> {
    // One client for all samples: a new one per call would leave a closed connection (and its
    // port) behind several times every two seconds.
    static CLIENT: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(local_client);
    let r = CLIENT.get(url).timeout(Duration::from_millis(900)).send().await.ok()?;
    r.status().is_success().then_some(())?;
    r.text().await.ok()
}

#[tauri::command]
pub async fn telemetry_sample(
    state: State<'_, AppState>,
    target: String,
) -> Result<TelemetrySample, String> {
    let mut notes = Vec::new();

    // Which engine process and port belong to the selected target.
    let (pid, port): (Option<u32>, Option<u16>) = match target.as_str() {
        "x64" => state.x64.engine_endpoint().await.map(|(p, port)| (Some(p), Some(port))).unwrap_or((None, None)),
        "wos" => {
            let up = state.local.server_alive().await;
            (state.local.serve_pid().await, up.then(GeniexLocalAdapter::serve_port))
        }
        _ => {
            notes.push("remote target: the remote host's counters are not polled".to_string());
            (None, None)
        }
    };
    if port.is_none() && target != "remote" {
        notes.push("no engine is running yet: load a model or send a prompt".to_string());
    }

    let (metrics_text, status_text) = match port {
        Some(p) => {
            let base = format!("http://127.0.0.1:{p}");
            let m = get_text(&format!("{base}/metrics")).await;
            let s = if target == "wos" { get_text(&format!("{base}/status")).await } else { None };
            if m.is_none() {
                notes.push("engine /metrics not reachable (engine busy loading, or started without --metrics)".into());
            }
            (m, s)
        }
        None => (None, None),
    };

    let mut tele = state.telemetry.lock().await;
    let now_counters = metrics_text.as_deref().map(|t| telemetry::engine_counters(&telemetry::parse_prometheus(t)));
    let key = format!("{target}:{:?}:{:?}", pid, port);
    let prev = tele.prev.as_ref().filter(|(k, _)| *k == key).map(|(_, c)| c.clone());
    let throughput = now_counters.as_ref().map(|n| telemetry::throughput(prev.as_ref(), n));
    if let Some(n) = &now_counters {
        tele.prev = Some((key, n.clone()));
    }

    tele.sys.refresh_memory();
    tele.sys.refresh_cpu_usage();
    let me = Pid::from_u32(std::process::id());
    let mut watch = vec![me];
    if let Some(p) = pid {
        watch.push(Pid::from_u32(p));
    }
    tele.sys.refresh_processes(ProcessesToUpdate::Some(&watch), true);
    let rss = |p: Pid| tele.sys.process(p).map(|x| x.memory() as f64 / 1_048_576.0);
    // sysinfo counts one full core as 100%.
    let cores = tele.sys.cpus().len().max(1) as f64;
    let engine_primed = pid.is_some() && tele.cpu_primed_engine == pid;
    let engine = pid.and_then(|p| {
        let pid = Pid::from_u32(p);
        tele.sys.process(pid).map(|x| EngineProcess {
            pid: p,
            name: x.name().to_string_lossy().to_string(),
            rss_mb: x.memory() as f64 / 1_048_576.0,
            cpu_percent: engine_primed.then(|| (x.cpu_usage() as f64 / cores).min(100.0)),
        })
    });
    let app_rss_mb = rss(me).unwrap_or(0.0);
    tele.cpu_primed_engine = engine.as_ref().map(|e| e.pid);
    let gb = |b: u64| (b as f64 / 1_073_741_824.0 * 10.0).round() / 10.0;
    let (ram_used_gb, ram_total_gb) = (gb(tele.sys.used_memory()), gb(tele.sys.total_memory()));
    // CPU use is a difference between two readings, so the first one means nothing (it read 100%).
    let cpu_percent = std::mem::replace(&mut tele.cpu_primed, true).then(|| tele.sys.global_cpu_usage() as f64);
    let pdh::Reading { gpu, npu, mut adapters } = tele.util.read(pid);
    drop(tele);
    let gpu_split = target == "x64" && state.x64.gpu_split().await;
    let status = status_text.and_then(|t| serde_json::from_str(&t).ok()).map(|v| telemetry::parse_status(&v));
    let npu = telemetry::npu_visibility(npu, status.as_ref());
    for a in adapters.iter_mut().filter(|a| a.kind.contains("NPU")) {
        a.util = telemetry::npu_visibility(a.util.clone(), status.as_ref());
    }
    let engine_memory = match target.as_str() {
        "x64" => state.x64.engine_memory().await,
        "wos" => state.local.engine_memory(status.as_ref()).await,
        _ => None,
    };
    let (engine_memory, engine_memory_note) = match engine_memory {
        Some(Ok(m)) => (Some(m), None),
        Some(Err(why)) => (None, Some(why)),
        None => (None, None),
    };
    if !npu.available {
        if let Some(r) = &npu.reason {
            notes.push(format!("NPU utilisation: {r}"));
        }
    }

    Ok(TelemetrySample {
        ts_ms: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
        app_rss_mb,
        ram_used_gb,
        ram_total_gb,
        cpu_percent,
        engine,
        gpu,
        npu,
        adapters,
        engine_memory,
        engine_memory_note,
        gpu_split,
        throughput,
        requests_processing: now_counters.as_ref().map(|c| c.requests_processing),
        kv_cache_ratio: now_counters.as_ref().and_then(|c| c.kv_cache_ratio),
        status,
        notes,
    })
}

/// The PC's running totals. Two readings give what was used in between.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    /// Energy of the whole PC and the meter's clock; `None` where the PC does not measure it.
    pub energy_j: Option<f64>,
    pub meter_ms: Option<f64>,
    /// Processor time of all cores, idle and in all; `None` when Windows does not say.
    pub cpu_idle_ms: Option<f64>,
    pub cpu_all_ms: Option<f64>,
    pub on_battery: bool,
}

#[cfg(windows)]
fn cpu_totals() -> Option<(f64, f64)> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::GetSystemTimes;
    let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
    unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) }.ok()?;
    let ms = |t: FILETIME| (((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64) as f64 / 10_000.0;
    // Kernel time includes the idle time.
    Some((ms(idle), ms(kernel) + ms(user)))
}

#[cfg(not(windows))]
fn cpu_totals() -> Option<(f64, f64)> {
    None
}

#[tauri::command]
pub async fn usage_totals() -> UsageTotals {
    static METER: std::sync::LazyLock<std::sync::Mutex<pdh::EnergyMeter>> =
        std::sync::LazyLock::new(|| std::sync::Mutex::new(pdh::EnergyMeter::open()));
    let energy = METER.lock().ok().and_then(|mut m| m.read());
    let cpu = cpu_totals();
    UsageTotals {
        energy_j: energy.map(|e| e.0),
        meter_ms: energy.map(|e| e.1),
        cpu_idle_ms: cpu.map(|c| c.0),
        cpu_all_ms: cpu.map(|c| c.1),
        on_battery: crate::library::embed::on_battery(),
    }
}

// ---- run history ------------------------------------------------------------------

#[tauri::command]
pub fn run_save(state: State<'_, AppState>, run: RunRow) -> Result<(), String> {
    state.storage.save_run(&run)
}

#[tauri::command]
pub fn run_list(state: State<'_, AppState>, kind: String, limit: Option<u32>) -> Result<Vec<RunRow>, String> {
    state.storage.list_runs(&kind, limit.unwrap_or(50).min(500))
}

#[tauri::command]
pub fn run_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.storage.delete_run(&id)
}

/// Saves a report (CSV / JSON / Markdown) where the user picks.
#[tauri::command]
pub async fn save_text_file(app: AppHandle, suggested_name: String, contents: String) -> Result<Option<String>, String> {
    let name: String = suggested_name.chars().filter(|c| c.is_ascii_alphanumeric() || "-_. ".contains(*c)).collect();
    // Without a start folder the installed app opens the dialog in its own program folder.
    let documents = app.path().document_dir().ok().filter(|d| d.is_dir());
    let picked = tokio::task::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_file_name(name);
        if let Some(dir) = documents {
            dialog = dialog.set_directory(dir);
        }
        dialog.save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    match picked {
        Some(p) => {
            std::fs::write(&p, contents).map_err(|e| format!("cannot write {}: {e}", p.display()))?;
            Ok(Some(p.to_string_lossy().to_string()))
        }
        None => Ok(None),
    }
}

// ---- bench tools ------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub found: bool,
    pub path: Option<String>,
    pub supported: bool,
    pub note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchStatus {
    pub llama_bench: ToolStatus,
    pub geniex_bench: ToolStatus,
}

const GENIEX_BENCH_URL: &str =
    "https://qaihub-public-assets.s3.us-west-2.amazonaws.com/qai-hub-geniex/geniex-bench-windows-arm64.zip";

fn geniex_bench_dir() -> PathBuf {
    hardware::default_runtime_dir().join("geniex-bench")
}

fn geniex_bench_exe() -> Option<PathBuf> {
    bench::find_exe(&geniex_bench_dir(), "geniex-bench.exe")
}

#[tauri::command]
pub fn bench_status(state: State<'_, AppState>) -> BenchStatus {
    let lb = state.x64.runtime_dir().join("llama-bench.exe");
    let gb = geniex_bench_exe();
    let arm = cfg!(target_arch = "aarch64");
    BenchStatus {
        llama_bench: ToolStatus {
            found: lb.is_file(),
            path: lb.is_file().then(|| lb.to_string_lossy().to_string()),
            supported: true,
            note: "Ships in the llama.cpp release ZIP next to llama-server.".into(),
        },
        geniex_bench: ToolStatus {
            found: gb.is_some(),
            path: gb.map(|p| p.to_string_lossy().to_string()),
            supported: arm,
            note: if arm {
                "Standalone Windows ARM64 binary from Qualcomm's public AI Hub bucket.".into()
            } else {
                "geniex-bench is a Windows ARM64 / Linux ARM64 binary and cannot run on this x64 PC. Use llama-bench here.".into()
            },
        },
    }
}

/// Benchmarks and option changes stop an engine, which would cut off a streaming reply.
fn refuse_during_chat(state: &AppState) -> Result<(), String> {
    if state.cancel.lock().unwrap().is_empty() {
        Ok(())
    } else {
        Err("A response is being generated. Stop it before running a benchmark or applying engine options.".into())
    }
}

/// Puts `geniex serve` back while Remote Host Mode shares it; its clients get 502 otherwise.
async fn restore_host_server(state: &AppState) -> Result<(), String> {
    if state.remote_host.lock().await.is_some() {
        state.local.ensure_server().await?;
    }
    Ok(())
}

const BENCH_BUSY: &str = "A benchmark is already running. Wait for it to finish.";

#[tauri::command]
pub async fn bench_run_llama(
    state: State<'_, AppState>,
    model: String,
    n_prompt: u32,
    n_gen: u32,
    reps: u32,
    device: Option<ComputeDevice>,
) -> Result<Vec<BenchCell>, String> {
    let _running = state.bench.try_lock().map_err(|_| BENCH_BUSY)?;
    refuse_during_chat(&state)?;
    let path = modelstore::resolve_gguf(state.x64.models_dir(), &model)?;
    let device = device.unwrap_or_default();
    let (ngl, gpus) = state.x64.resolve_device(device).await?;
    let args = bench::llama_bench_args(&path, n_prompt, n_gen, reps, ngl, &gpus)?;
    // A running chat server would compete for memory and skew the numbers: sequential by design.
    crate::runtime::backend::InferenceBackend::shutdown(state.x64.as_ref()).await;
    (state.log)("bench", &format!("llama-bench {}", args.join(" ")));
    let mut cells = bench::run_llama_bench(&state.x64.runtime_dir().join("llama-bench.exe"), &args).await;
    if let (Ok(cells), ComputeDevice::Dgpu | ComputeDevice::Igpu) = (&mut cells, device) {
        // llama-bench only says "gpu"; saved runs should tell the two apart.
        let name = if device == ComputeDevice::Dgpu { "dgpu" } else { "igpu" };
        for c in cells {
            c.cell_id = c.cell_id.replace("-llama_cpp-gpu", &format!("-llama_cpp-{name}"));
            c.device = name.into();
        }
    }
    match &cells {
        Ok(c) => (state.log)("bench", &format!("llama-bench finished: {} cell(s)", c.len())),
        Err(e) => (state.log)("bench", &format!("llama-bench failed: {e}")),
    }
    cells
}

#[tauri::command]
pub async fn bench_run_geniex(
    state: State<'_, AppState>,
    rows: Vec<MatrixRow>,
    extra_args: Option<Vec<String>>,
) -> Result<Vec<BenchCell>, String> {
    if !cfg!(target_arch = "aarch64") {
        return Err("geniex-bench runs on Windows/Linux ARM64 only.".into());
    }
    let _running = state.bench.try_lock().map_err(|_| BENCH_BUSY)?;
    refuse_during_chat(&state)?;
    let exe = geniex_bench_exe().ok_or("geniex-bench is not installed: download it in the Bench tab.")?;
    let tsv = bench::matrix_tsv(&rows)?;
    let dir = std::env::temp_dir().join(format!("geniex-studio-bench-{:08x}", rand::random::<u32>()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let matrix = dir.join("matrix.tsv");
    std::fs::write(&matrix, tsv).map_err(|e| e.to_string())?;
    let extra = extra_args.unwrap_or_default();
    if extra.iter().any(|a| a.contains('\n') || a.contains('\0')) {
        return Err("invalid extra argument".into());
    }
    crate::runtime::backend::InferenceBackend::shutdown(state.local.as_ref()).await;
    (state.log)("bench", &format!("geniex-bench matrix of {} row(s)", rows.len()));
    let r = bench::run_geniex_bench(&exe, &matrix, &dir.join("out"), &extra).await;
    let _ = std::fs::remove_dir_all(&dir);
    if let Err(e) = restore_host_server(&state).await {
        (state.log)("bench", &format!("geniex serve could not be restarted for Remote Host: {e}"));
    }
    r
}

#[tauri::command]
pub async fn bench_download_geniex(
    state: State<'_, AppState>,
    on_progress: Channel<InstallProgress>,
) -> Result<String, String> {
    if !cfg!(target_arch = "aarch64") {
        return Err("geniex-bench is a Windows ARM64 binary: it cannot run on this x64 PC.".into());
    }
    let guard = state.transfer.begin()?;
    let sink = progress_sink(on_progress);
    let dir = geniex_bench_dir();
    tokio::fs::create_dir_all(dir.join(".download")).await.map_err(|e| e.to_string())?;
    let zip = dir.join(".download").join("geniex-bench-windows-arm64.zip");
    let client = crate::runtime::x64_compat::download_client("GenieXStudio-BenchInstaller")?;
    // Qualcomm publishes no checksum for this archive; the size is checked against Content-Length.
    let file = modelstore::HfFile { path: "geniex-bench-windows-arm64.zip".into(), size: 0, sha256: None };
    modelstore::download_one(&client, GENIEX_BENCH_URL, None, &zip, &file, 0, 0, &sink, &guard.cancel).await?;
    let n = bench::extract_all(&zip, &dir);
    let _ = std::fs::remove_file(&zip);
    let n = n?;
    geniex_bench_exe().ok_or("the archive did not contain geniex-bench.exe")?;
    Ok(format!("Installed geniex-bench ({n} files) into {}", dir.display()))
}

#[tauri::command]
pub async fn bench_import_geniex_zip(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let _guard = state.transfer.begin()?;
    let dir = geniex_bench_dir();
    let dest = dir.clone();
    let n = tokio::task::spawn_blocking(move || bench::extract_all(Path::new(path.trim().trim_matches('"')), &dest))
        .await
        .map_err(|e| e.to_string())??;
    geniex_bench_exe().ok_or("the archive did not contain geniex-bench.exe")?;
    Ok(format!("Imported geniex-bench ({n} files) into {}", dir.display()))
}

// ---- power-user options -------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedView {
    pub options: AdvancedOptions,
    pub preview: String,
    pub restarted: bool,
}

fn preview_for(opts: &AdvancedOptions) -> String {
    let exe = GeniexLocalAdapter::find_exe().unwrap_or_else(|| PathBuf::from("geniex.exe"));
    match advanced::build(opts) {
        Ok(x) => advanced::command_preview(&exe, GeniexLocalAdapter::serve_port(), &x),
        Err(e) => format!("invalid: {e}"),
    }
}

#[tauri::command]
pub fn advanced_get(state: State<'_, AppState>) -> AdvancedView {
    let options = state.local.advanced();
    AdvancedView { preview: preview_for(&options), options, restarted: false }
}

#[tauri::command]
pub async fn advanced_set(
    state: State<'_, AppState>,
    options: AdvancedOptions,
) -> Result<AdvancedView, String> {
    refuse_during_chat(&state)?;
    let restarted = state.local.set_advanced(options.clone()).await?;
    advanced::save(&advanced::settings_path(), &options)?;
    (state.log)(
        "geniex",
        &format!("advanced options applied{}", if restarted { "; geniex serve stopped and restarts on the next request" } else { "" }),
    );
    // A running benchmark restores the server itself; starting it now would skew the run.
    if state.bench.try_lock().is_ok() {
        restore_host_server(&state)
            .await
            .map_err(|e| format!("Options saved, but geniex serve could not be restarted for Remote Host: {e}"))?;
    }
    Ok(AdvancedView { preview: preview_for(&options), options, restarted })
}

#[cfg(test)]
mod polling_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn samples_reuse_one_connection() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/metrics", listener.local_addr().unwrap());
        let accepted = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = accepted.clone();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = listener.accept().await {
                count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    while s.read(&mut buf).await.is_ok_and(|n| n > 0) {
                        let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").await;
                    }
                });
            }
        });
        for _ in 0..5 {
            assert_eq!(get_text(&url).await.as_deref(), Some("ok"));
        }
        assert_eq!(accepted.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}
