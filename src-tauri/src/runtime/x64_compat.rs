//! `X64CompatAdapter`: runs a llama.cpp `llama-server` (Vulkan/CPU) as a managed
//! sidecar on Intel/AMD Windows PCs, presented in the UI as "x64 Compat Engine".
//!
//! The binary is NOT bundled (Tauri `externalBin` is unused): it is downloaded on
//! first run (SHA256-verified) or imported from an offline ZIP into
//! `%LOCALAPPDATA%\GenieXStudio\runtimes\`.

use super::backend::{AudioStyle, ChatRequest, ChunkSink, HistoryMessage, InferenceBackend, LogSink};
use super::device::{parse_device_list, pick_gpus, ComputeDevice};
use super::{InstallProgress, ProgressSink, StreamChunk};
use crate::modelstore::{self, GgufModel};
use super::proc::{free_port, local_client, run_capture, spawn_managed, stop_child, wait_http_ready};
use super::sse::stream_chat_completions;
use crate::hardware::{self, DxCoreAdapterInfo};
use crate::telemetry::memory::{EngineMemory, MemoryTracker};
use async_trait::async_trait;
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinHandle;

const SERVER_EXE: &str = "llama-server.exe";
/// The recent releases, newest first. Not `/releases/latest`: ggml-org publishes its
/// binaries as `bNNNN` pre-releases, and "latest" can point at a release without assets.
const RELEASES_API: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=20";
pub const BADGE: &str = "x64 Compat Engine · Vulkan/CPU";
/// Prompt tokens per batch. llama-server drops a cancelled request only between two batches; with
/// its default of 2048 a PC without a graphics card can be busy for half a minute. The speed was the
/// same with both on a CPU.
const BATCH_TOKENS: &str = "512";
/// Tells llama-server how much memory, in MiB, it may use to keep chats that are not open now.
/// Without it, that is 8 GB. Set in the environment because a build that does not know the
/// setting ignores it there, but would not start with an unknown argument.
const KEPT_CHATS_ENV: &str = "LLAMA_ARG_CACHE_RAM";
const DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest silence accepted from a download server. There is no total timeout: files are large.
const DOWNLOAD_STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// HTTP client for runtime downloads (through the normal system proxy).
pub fn download_client(user_agent: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(user_agent)
        .connect_timeout(DOWNLOAD_CONNECT_TIMEOUT)
        .read_timeout(DOWNLOAD_STALL_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())
}

struct Running {
    child: Child,
    port: u16,
    model_path: PathBuf,
    n_ctx: u32,
    device: ComputeDevice,
    /// Started without `-ngl` because the whole model did not fit in graphics memory.
    split: bool,
}

/// The engine reading a finished reply before the next question comes.
struct ReadAhead {
    /// `history_id` of what it reads.
    history: u64,
    task: JoinHandle<()>,
}

fn history_id(history: &[HistoryMessage]) -> u64 {
    let mut h = DefaultHasher::new();
    history.hash(&mut h);
    h.finish()
}

/// Lines llama.cpp prints when a model or its buffers do not fit in graphics memory or RAM.
fn is_out_of_memory(line: &str) -> bool {
    ["ErrorOutOfDeviceMemory", "ErrorOutOfHostMemory", "unable to allocate", "failed to allocate"]
        .iter()
        .any(|m| line.contains(m))
}

/// The app asks `/health` and `/metrics` every two seconds, and `-lv 4` logs each request.
fn is_own_poll(line: &str) -> bool {
    line.contains("done request: GET /metrics ") || line.contains("done request: GET /health ")
}

/// The arguments that make llama-server print its buffer sizes, read from its own help text.
/// In builds where level 4 means "debug", it would also print the conversation.
fn log_args(help: &str) -> Vec<String> {
    let described = help.lines().any(|l| l.trim().starts_with("- 4: trace"));
    if described { vec!["-lv".into(), "4".into()] } else { Vec::new() }
}

/// The memory for kept chats, in MiB: 1/32 of the RAM, so about 256 with 8 GB and 512 with 16 GB.
/// A chat that is no longer kept is read again when the user goes back to it. The open chat does
/// not need this memory.
fn kept_chats_mib(total_ram_bytes: u64) -> u64 {
    (total_ram_bytes / (1024 * 1024) / 32).clamp(128, 1024)
}

pub struct X64CompatAdapter {
    runtime_dir: PathBuf,
    models_dir: PathBuf,
    log: LogSink,
    client: reqwest::Client,
    running: Mutex<Option<Running>>,
    memory: MemoryTracker,
    /// `log_args` of the installed llama-server, with the file time they were read at.
    log_args: Mutex<Option<(SystemTime, Vec<String>)>>,
    read_ahead: std::sync::Mutex<Option<ReadAhead>>,
}

impl X64CompatAdapter {
    pub fn new(log: LogSink) -> Self {
        Self::with_dirs(
            hardware::default_runtime_dir(),
            hardware::default_models_dir(),
            log,
        )
    }

    pub fn with_dirs(runtime_dir: PathBuf, models_dir: PathBuf, log: LogSink) -> Self {
        Self {
            runtime_dir,
            models_dir,
            log,
            client: local_client(),
            running: Mutex::new(None),
            memory: MemoryTracker::default(),
            log_args: Mutex::new(None),
            read_ahead: std::sync::Mutex::new(None),
        }
    }

    /// PID and port of the llama-server this adapter runs, if any.
    pub async fn engine_endpoint(&self) -> Option<(u32, u16)> {
        let slot = self.running.lock().await;
        slot.as_ref().and_then(|r| r.child.id().map(|pid| (pid, r.port)))
    }

    pub fn runtime_dir(&self) -> &Path {
        &self.runtime_dir
    }

    pub fn models_dir(&self) -> &Path {
        &self.models_dir
    }

    pub fn runtime_ready(&self) -> bool {
        self.runtime_dir.join(SERVER_EXE).is_file()
    }

    /// GGUF models in the models folder and its sub-folders (projectors excluded).
    pub fn list_ggufs(&self) -> Vec<GgufModel> {
        modelstore::scan_ggufs(&self.models_dir)
    }

    /// Maps a model id (`local-gguf/<rel>`, bare name or absolute path) to a GGUF file.
    pub fn resolve_model(&self, model_id: &str) -> Result<PathBuf, String> {
        modelstore::resolve_gguf(&self.models_dir, model_id)
    }

    /// The vision/audio projector that belongs to `model`.
    fn mmproj_for(&self, model: &Path) -> Option<PathBuf> {
        mmproj_for_model(model)
    }

    /// Conservative default: integrated GPUs (Intel UHD/Iris, AMD iGPU) can hit
    /// Windows TDR resets under heavy Vulkan offload, so run on CPU unless a
    /// discrete GPU is present.
    pub fn default_ngl(adapters: &[DxCoreAdapterInfo]) -> i32 {
        if adapters.iter().any(|a| a.is_discrete_gpu) {
            99
        } else {
            0
        }
    }

    /// `-ngl 0` alone does not keep a Vulkan build off the GPU: llama.cpp still sends prompts of
    /// 32+ tokens and the picture projector there, and an integrated GPU can answer with garbage
    /// (seen on Adreno: every logit broken, so only the tokens 0-39 come out).
    fn offload_args(ngl: i32, gpus: &[String], projector: bool) -> Vec<String> {
        let mut args = vec!["-ngl".to_string(), ngl.to_string()];
        if !gpus.is_empty() {
            args.extend(["--device".into(), gpus.join(",")]);
        }
        if ngl == 0 {
            args.extend(["--device".into(), "none".into()]);
            if projector {
                args.push("--no-mmproj-offload".into());
            }
        }
        args
    }

    /// The offload arguments to start llama-server with, tried in order. `-ngl 99` switches
    /// llama.cpp's own fitting off, so a model larger than the graphics memory exits while
    /// loading. Without `-ngl` it keeps on the card the layers that fit and runs the rest on
    /// the CPU. That is for automatic mode only: a GPU the user picked runs the whole model.
    fn offload_plans(device: ComputeDevice, ngl: i32, gpus: &[String], projector: bool) -> Vec<Vec<String>> {
        let mut plans = vec![Self::offload_args(ngl, gpus, projector)];
        if ngl > 0 && device == ComputeDevice::Auto {
            plans.push(Vec::new());
        }
        plans
    }

    /// The `-ngl` value for `device`, and the GPUs to name with `--device` (none in automatic
    /// and CPU mode).
    pub async fn resolve_device(&self, device: ComputeDevice) -> Result<(i32, Vec<String>), String> {
        match device {
            ComputeDevice::Auto => Ok((Self::default_ngl(&hardware::enumerate_dxcore_adapters()), Vec::new())),
            ComputeDevice::Cpu => Ok((0, Vec::new())),
            ComputeDevice::Npu => Err(device.unavailable()),
            ComputeDevice::Dgpu | ComputeDevice::Igpu => {
                let mut cmd = Command::new(self.runtime_dir.join(SERVER_EXE));
                cmd.current_dir(&self.runtime_dir).arg("--list-devices");
                let (_, out, _) = run_capture(cmd, Duration::from_secs(30)).await?;
                let listed = parse_device_list(&out);
                let gpus = pick_gpus(device, &listed, &hardware::enumerate_dxcore_adapters());
                if gpus.is_empty() {
                    (self.log)("llama-server", &format!("no {} among {listed:?}", device.label()));
                    return Err(device.unavailable());
                }
                Ok((99, gpus))
            }
        }
    }

    /// True when the running model is split between the graphics card and the CPU.
    pub async fn gpu_split(&self) -> bool {
        self.running.lock().await.as_ref().is_some_and(|r| r.split)
    }

    /// Memory the running engine set aside, or why it is not known. `None` without an engine.
    pub async fn engine_memory(&self) -> Option<Result<EngineMemory, String>> {
        self.running.lock().await.as_ref()?;
        Some(self.memory.snapshot().ok_or_else(|| {
            "this llama.cpp build does not print its buffer sizes; install the newest runtime".to_string()
        }))
    }

    async fn installed_log_args(&self) -> Vec<String> {
        let exe = self.runtime_dir.join(SERVER_EXE);
        let Ok(modified) = std::fs::metadata(&exe).and_then(|m| m.modified()) else { return Vec::new() };
        let mut known = self.log_args.lock().await;
        if let Some((at, args)) = known.as_ref() {
            if *at == modified {
                return args.clone();
            }
        }
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&self.runtime_dir).arg("--help");
        // Not remembered when it fails, so the next start asks again.
        let Ok((_, out, err)) = run_capture(cmd, Duration::from_secs(20)).await else { return Vec::new() };
        let args = log_args(&format!("{out}\n{err}"));
        *known = Some((modified, args.clone()));
        args
    }

    fn chat_url(port: u16) -> String {
        format!("http://127.0.0.1:{port}/v1/chat/completions")
    }

    fn chat_body(req: &ChatRequest) -> Map<String, Value> {
        let mut body = req.openai_body_with(AudioStyle::LlamaServer);
        body.insert("reasoning_format".into(), json!("deepseek"));
        if req.enable_think && overthinks(&req.model) {
            body.insert("thinking_budget_tokens".into(), json!(THINK_TOKENS));
        }
        body.insert(
            "chat_template_kwargs".into(),
            json!({ "enable_thinking": req.enable_think }),
        );
        body
    }

    /// Makes the engine read `req.history` while the user reads the reply, so that the next
    /// question only has to wait for itself to be read.
    ///
    /// The engine keeps the tokens it generated, but they are not what the next request starts
    /// with: chat templates leave the thinking out of earlier replies (Qwen3 also an empty one),
    /// and a long chat loses its oldest messages. From the first difference on, all is read again.
    ///
    /// Does nothing unless the engine already runs with the settings of `req`. `chat_started` is
    /// asked last, so that this never gets in the way of a chat that has just begun.
    pub async fn read_ahead(&self, req: &ChatRequest, chat_started: impl Fn() -> bool) {
        let Ok(model_path) = self.resolve_model(&req.model) else { return };
        let port = match self.running.lock().await.as_ref() {
            Some(r) if r.model_path == model_path && r.n_ctx == req.n_ctx && r.device == req.device => r.port,
            _ => return,
        };
        // The template needs a question after the last reply. The next one takes its place, and
        // the engine keeps everything before it.
        let next = ChatRequest { prompt: ".".into(), images: Vec::new(), audios: Vec::new(), ..req.clone() };
        let mut body = Self::chat_body(&next);
        body.insert("stream".into(), json!(false));
        body.remove("stream_options");
        body.insert("max_tokens".into(), json!(0));
        let request = self.client.post(Self::chat_url(port)).json(&body);

        let mut slot = self.read_ahead.lock().unwrap();
        if chat_started() {
            return;
        }
        let log = self.log.clone();
        let task = tokio::spawn(async move {
            let done = async { request.send().await?.error_for_status()?.json::<Value>().await };
            match done.await {
                Ok(v) => {
                    let timing = |name: &str| v.pointer(&format!("/timings/{name}")).and_then(Value::as_f64).unwrap_or(0.0);
                    log(
                        "llama-server",
                        &format!("read ahead for the next question: {} tokens in {:.0} ms", timing("prompt_n"), timing("prompt_ms")),
                    );
                }
                // The next question is then read as a whole, as without this.
                Err(e) => log("llama-server", &format!("reading ahead failed: {e}")),
            }
        });
        if let Some(old) = slot.replace(ReadAhead { history: history_id(&req.history), task }) {
            old.task.abort();
        }
    }

    /// Ends the reading ahead before a chat starts. If it reads what `req` starts with, it is
    /// waited for: the same tokens would have to be read anyway. `false` when Stop was pressed.
    async fn finish_read_ahead(&self, req: &ChatRequest, cancel: &Notify) -> bool {
        let Some(mut ahead) = self.read_ahead.lock().unwrap().take() else { return true };
        if ahead.history == history_id(&req.history) {
            tokio::select! {
                _ = &mut ahead.task => return true,
                _ = cancel.notified() => {}
            }
            ahead.task.abort();
            return false;
        }
        ahead.task.abort();
        true
    }

    async fn stop_locked(&self, slot: &mut Option<Running>) {
        if let Some(ahead) = self.read_ahead.lock().unwrap().take() {
            ahead.task.abort();
        }
        if let Some(mut r) = slot.take() {
            (self.log)("llama-server", "stopping server");
            stop_child(&mut r.child).await;
        }
    }

    // ---- installation -----------------------------------------------------

    /// Imports an offline llama.cpp Windows ZIP (must contain `llama-server.exe`).
    pub async fn import_zip(&self, zip_path: &str) -> Result<String, String> {
        {
            let mut slot = self.running.lock().await;
            self.stop_locked(&mut slot).await;
        }
        let zip_path = PathBuf::from(zip_path);
        let dest = self.runtime_dir.clone();
        let files = tokio::task::spawn_blocking(move || extract_runtime_zip(&zip_path, &dest))
            .await
            .map_err(|e| e.to_string())??;
        let msg = format!("Imported {files} files into {}", self.runtime_dir.display());
        (self.log)("runtime_setup", &msg);
        Ok(msg)
    }

    /// Downloads the latest llama.cpp Vulkan build from GitHub Releases, verifies
    /// its SHA256 against the digest published by GitHub, and extracts it.
    pub async fn download_latest(
        &self,
        progress: ProgressSink<'_>,
    ) -> Result<String, String> {
        let emit = |stage: &str, downloaded: u64, total: Option<u64>, message: &str| {
            progress(InstallProgress {
                stage: stage.to_string(),
                downloaded,
                total,
                message: message.to_string(),
            })
        };
        let client = download_client("GenieXStudio-RuntimeInstaller")?;

        emit("resolve", 0, None, "Looking for the newest llama.cpp release with a Windows Vulkan build");
        let releases: Value = client
            .get(RELEASES_API)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("GitHub release lookup failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("GitHub release lookup failed: {e}"))?
            .json()
            .await
            .map_err(|e| format!("GitHub release JSON invalid: {e}"))?;
        let asset = first_release_with(&releases, select_asset)?;
        (self.log)(
            "runtime_setup",
            &format!("selected asset {} ({} bytes)", asset.name, asset.size),
        );
        let expected = asset.sha256.clone().ok_or_else(|| {
            "GitHub did not publish a SHA256 digest for this asset, so it cannot be verified. \
             Download the ZIP manually and use \"Import ZIP\" instead."
                .to_string()
        })?;

        let tmp_dir = self.runtime_dir.join(".download");
        tokio::fs::create_dir_all(&tmp_dir)
            .await
            .map_err(|e| e.to_string())?;
        let zip_path = tmp_dir.join(format!("{}.part", asset.name));

        let resp = client
            .get(&asset.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("download failed: {e}"))?;
        let total = resp.content_length().or(Some(asset.size));
        let mut file = std::fs::File::create(&zip_path).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut downloaded = 0u64;
        let mut last_emit = 0u64;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| format!("download interrupted: {e}"))?;
            hasher.update(&bytes);
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            downloaded += bytes.len() as u64;
            if downloaded - last_emit > 512 * 1024 {
                last_emit = downloaded;
                emit("download", downloaded, total, &asset.name);
            }
        }
        drop(file);

        emit("verify", downloaded, total, "Verifying SHA256");
        let actual = format!("{:x}", hasher.finalize());
        if !actual.eq_ignore_ascii_case(&expected) {
            let _ = std::fs::remove_file(&zip_path);
            return Err(format!(
                "SHA256 mismatch: expected {expected}, got {actual}. The download was discarded."
            ));
        }

        emit("extract", downloaded, total, "Extracting runtime");
        let msg = self.import_zip(&zip_path.to_string_lossy()).await;
        let _ = std::fs::remove_file(&zip_path);
        let msg = msg?;
        emit("done", downloaded, total, &msg);
        Ok(msg)
    }
}

#[derive(Debug, PartialEq)]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
    pub sha256: Option<String>,
}

/// Walks a GitHub releases list (newest first, drafts skipped) and returns what `select`
/// finds in the first release that has it. A single release object works too.
pub fn first_release_with<T>(
    releases: &Value,
    select: impl Fn(&Value) -> Result<T, String>,
) -> Result<T, String> {
    let list: Vec<&Value> = match releases.as_array() {
        Some(a) => a.iter().collect(),
        None => vec![releases],
    };
    let mut last_err = None;
    for release in list {
        if release.get("draft").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        match select(release) {
            Ok(found) => return Ok(found),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err
        .map(|e| format!("{e} (looked through the most recent releases)"))
        .unwrap_or_else(|| "GitHub returned no releases".to_string()))
}

/// The vision/audio projector that belongs to `model`.
    fn mmproj_for(&self, model: &Path) -> Option<PathBuf> {
        mmproj_for_model(model)
    }

    /// Conservative default: integrated GPUs (Intel UHD/Iris, AMD iGPU) can hit
    /// Windows TDR resets under heavy Vulkan offload, so run on CPU unless a
    /// discrete GPU is present.
    pub fn default_ngl(adapters: &[DxCoreAdapterInfo]) -> i32 {
        if adapters.iter().any(|a| a.is_discrete_gpu) {
            99
        } else {
            0
        }
    }

    /// `-ngl 0` alone does not keep a Vulkan build off the GPU: llama.cpp still sends prompts of
    /// 32+ tokens and the picture projector there, and an integrated GPU can answer with garbage
    /// (seen on Adreno: every logit broken, so only the tokens 0-39 come out).
    fn offload_args(ngl: i32, gpus: &[String], projector: bool) -> Vec<String> {
        let mut args = vec!["-ngl".to_string(), ngl.to_string()];
        if !gpus.is_empty() {
            args.extend(["--device".into(), gpus.join(",")]);
        }
        if ngl == 0 {
            args.extend(["--device".into(), "none".into()]);
            if projector {
                args.push("--no-mmproj-offload".into());
            }
        }
        args
    }

    /// The offload arguments to start llama-server with, tried in order. `-ngl 99` switches
    /// llama.cpp's own fitting off, so a model larger than the graphics memory exits while
    /// loading. Without `-ngl` it keeps on the card the layers that fit and runs the rest on
    /// the CPU. That is for automatic mode only: a GPU the user picked runs the whole model.
    fn offload_plans(device: ComputeDevice, ngl: i32, gpus: &[String], projector: bool) -> Vec<Vec<String>> {
        let mut plans = vec![Self::offload_args(ngl, gpus, projector)];
        if ngl > 0 && device == ComputeDevice::Auto {
            plans.push(Vec::new());
        }
        plans
    }

    /// The `-ngl` value for `device`, and the GPUs to name with `--device` (none in automatic
    /// and CPU mode).
    pub async fn resolve_device(&self, device: ComputeDevice) -> Result<(i32, Vec<String>), String> {
        match device {
            ComputeDevice::Auto => Ok((Self::default_ngl(&hardware::enumerate_dxcore_adapters()), Vec::new())),
            ComputeDevice::Cpu => Ok((0, Vec::new())),
            ComputeDevice::Npu => Err(device.unavailable()),
            ComputeDevice::Dgpu | ComputeDevice::Igpu => {
                let mut cmd = Command::new(self.runtime_dir.join(SERVER_EXE));
                cmd.current_dir(&self.runtime_dir).arg("--list-devices");
                let (_, out, _) = run_capture(cmd, Duration::from_secs(30)).await?;
                let listed = parse_device_list(&out);
                let gpus = pick_gpus(device, &listed, &hardware::enumerate_dxcore_adapters());
                if gpus.is_empty() {
                    (self.log)("llama-server", &format!("no {} among {listed:?}", device.label()));
                    return Err(device.unavailable());
                }
                Ok((99, gpus))
            }
        }
    }

    /// True when the running model is split between the graphics card and the CPU.
    pub async fn gpu_split(&self) -> bool {
        self.running.lock().await.as_ref().is_some_and(|r| r.split)
    }

    /// Memory the running engine set aside, or why it is not known. `None` without an engine.
    pub async fn engine_memory(&self) -> Option<Result<EngineMemory, String>> {
        self.running.lock().await.as_ref()?;
        Some(self.memory.snapshot().ok_or_else(|| {
            "this llama.cpp build does not print its buffer sizes; install the newest runtime".to_string()
        }))
    }

    async fn installed_log_args(&self) -> Vec<String> {
        let exe = self.runtime_dir.join(SERVER_EXE);
        let Ok(modified) = std::fs::metadata(&exe).and_then(|m| m.modified()) else { return Vec::new() };
        let mut known = self.log_args.lock().await;
        if let Some((at, args)) = known.as_ref() {
            if *at == modified {
                return args.clone();
            }
        }
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&self.runtime_dir).arg("--help");
        // Not remembered when it fails, so the next start asks again.
        let Ok((_, out, err)) = run_capture(cmd, Duration::from_secs(20)).await else { return Vec::new() };
        let args = log_args(&format!("{out}\n{err}"));
        *known = Some((modified, args.clone()));
        args
    }

    fn chat_url(port: u16) -> String {
        format!("http://127.0.0.1:{port}/v1/chat/completions")
    }

    fn chat_body(req: &ChatRequest) -> Map<String, Value> {
        let mut body = req.openai_body_with(AudioStyle::LlamaServer);
        body.insert("reasoning_format".into(), json!("deepseek"));
        if req.enable_think && overthinks(&req.model) {
            body.insert("thinking_budget_tokens".into(), json!(THINK_TOKENS));
        }
        body.insert(
            "chat_template_kwargs".into(),
            json!({ "enable_thinking": req.enable_think }),
        );
        body
    }

    /// Makes the engine read `req.history` while the user reads the reply, so that the next
    /// question only has to wait for itself to be read.
    ///
    /// The engine keeps the tokens it generated, but they are not what the next request starts
    /// with: chat templates leave the thinking out of earlier replies (Qwen3 also an empty one),
    /// and a long chat loses its oldest messages. From the first difference on, all is read again.
    ///
    /// Does nothing unless the engine already runs with the settings of `req`. `chat_started` is
    /// asked last, so that this never gets in the way of a chat that has just begun.
    pub async fn read_ahead(&self, req: &ChatRequest, chat_started: impl Fn() -> bool) {
        let Ok(model_path) = self.resolve_model(&req.model) else { return };
        let port = match self.running.lock().await.as_ref() {
            Some(r) if r.model_path == model_path && r.n_ctx == req.n_ctx && r.device == req.device => r.port,
            _ => return,
        };
        // The template needs a question after the last reply. The next one takes its place, and
        // the engine keeps everything before it.
        let next = ChatRequest { prompt: ".".into(), images: Vec::new(), audios: Vec::new(), ..req.clone() };
        let mut body = Self::chat_body(&next);
        body.insert("stream".into(), json!(false));
        body.remove("stream_options");
        body.insert("max_tokens".into(), json!(0));
        let request = self.client.post(Self::chat_url(port)).json(&body);

        let mut slot = self.read_ahead.lock().unwrap();
        if chat_started() {
            return;
        }
        let log = self.log.clone();
        let task = tokio::spawn(async move {
            let done = async { request.send().await?.error_for_status()?.json::<Value>().await };
            match done.await {
                Ok(v) => {
                    let timing = |name: &str| v.pointer(&format!("/timings/{name}")).and_then(Value::as_f64).unwrap_or(0.0);
                    log(
                        "llama-server",
                        &format!("read ahead for the next question: {} tokens in {:.0} ms", timing("prompt_n"), timing("prompt_ms")),
                    );
                }
                // The next question is then read as a whole, as without this.
                Err(e) => log("llama-server", &format!("reading ahead failed: {e}")),
            }
        });
        if let Some(old) = slot.replace(ReadAhead { history: history_id(&req.history), task }) {
            old.task.abort();
        }
    }

    /// Ends the reading ahead before a chat starts. If it reads what `req` starts with, it is
    /// waited for: the same tokens would have to be read anyway. `false` when Stop was pressed.
    async fn finish_read_ahead(&self, req: &ChatRequest, cancel: &Notify) -> bool {
        let Some(mut ahead) = self.read_ahead.lock().unwrap().take() else { return true };
        if ahead.history == history_id(&req.history) {
            tokio::select! {
                _ = &mut ahead.task => return true,
                _ = cancel.notified() => {}
            }
            ahead.task.abort();
            return false;
        }
        ahead.task.abort();
        true
    }

    async fn stop_locked(&self, slot: &mut Option<Running>) {
        if let Some(ahead) = self.read_ahead.lock().unwrap().take() {
            ahead.task.abort();
        }
        if let Some(mut r) = slot.take() {
            (self.log)("llama-server", "stopping server");
            stop_child(&mut r.child).await;
        }
    }

    // ---- installation -----------------------------------------------------

    /// Imports an offline llama.cpp Windows ZIP (must contain `llama-server.exe`).
    pub async fn import_zip(&self, zip_path: &str) -> Result<String, String> {
        {
            let mut slot = self.running.lock().await;
            self.stop_locked(&mut slot).await;
        }
        let zip_path = PathBuf::from(zip_path);
        let dest = self.runtime_dir.clone();
        let files = tokio::task::spawn_blocking(move || extract_runtime_zip(&zip_path, &dest))
            .await
            .map_err(|e| e.to_string())??;
        let msg = format!("Imported {files} files into {}", self.runtime_dir.display());
        (self.log)("runtime_setup", &msg);
        Ok(msg)
    }

    /// Downloads the latest llama.cpp Vulkan build from GitHub Releases, verifies
    /// its SHA256 against the digest published by GitHub, and extracts it.
    pub async fn download_latest(
        &self,
        progress: ProgressSink<'_>,
    ) -> Result<String, String> {
        let emit = |stage: &str, downloaded: u64, total: Option<u64>, message: &str| {
            progress(InstallProgress {
                stage: stage.to_string(),
                downloaded,
                total,
                message: message.to_string(),
            })
        };
        let client = download_client("GenieXStudio-RuntimeInstaller")?;

        emit("resolve", 0, None, "Looking for the newest llama.cpp release with a Windows Vulkan build");
        let releases: Value = client
            .get(RELEASES_API)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|e| format!("GitHub release lookup failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("GitHub release lookup failed: {e}"))?
            .json()
            .await
            .map_err(|e| format!("GitHub release JSON invalid: {e}"))?;
        let asset = first_release_with(&releases, select_asset)?;
        (self.log)(
            "runtime_setup",
            &format!("selected asset {} ({} bytes)", asset.name, asset.size),
        );
        let expected = asset.sha256.clone().ok_or_else(|| {
            "GitHub did not publish a SHA256 digest for this asset, so it cannot be verified. \
             Download the ZIP manually and use \"Import ZIP\" instead."
                .to_string()
        })?;

        let tmp_dir = self.runtime_dir.join(".download");
        tokio::fs::create_dir_all(&tmp_dir)
            .await
            .map_err(|e| e.to_string())?;
        let zip_path = tmp_dir.join(format!("{}.part", asset.name));

        let resp = client
            .get(&asset.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("download failed: {e}"))?;
        let total = resp.content_length().or(Some(asset.size));
        let mut file = std::fs::File::create(&zip_path).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut downloaded = 0u64;
        let mut last_emit = 0u64;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| format!("download interrupted: {e}"))?;
            hasher.update(&bytes);
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            downloaded += bytes.len() as u64;
            if downloaded - last_emit > 512 * 1024 {
                last_emit = downloaded;
                emit("download", downloaded, total, &asset.name);
            }
        }
        drop(file);

        emit("verify", downloaded, total, "Verifying SHA256");
        let actual = format!("{:x}", hasher.finalize());
        if !actual.eq_ignore_ascii_case(&expected) {
            let _ = std::fs::remove_file(&zip_path);
            return Err(format!(
                "SHA256 mismatch: expected {expected}, got {actual}. The download was discarded."
            ));
        }

        emit("extract", downloaded, total, "Extracting runtime");
        let msg = self.import_zip(&zip_path.to_string_lossy()).await;
        let _ = std::fs::remove_file(&zip_path);
        let msg = msg?;
        emit("done", downloaded, total, &msg);
        Ok(msg)
    }
}

#[derive(Debug, PartialEq)]
pub struct ReleaseAsset {
    pub name: String,
    pub url: String,
    pub size: u64,
    pub sha256: Option<String>,
}

/// Walks a GitHub releases list (newest first, drafts skipped) and returns what `select`
/// finds in the first release that has it. A single release object works too.
pub fn first_release_with<T>(
    releases: &Value,
    select: impl Fn(&Value) -> Result<T, String>,
) -> Result<T, String> {
    let list: Vec<&Value> = match releases.as_array() {
        Some(a) => a.iter().collect(),
        None => vec![releases],
    };
    let mut last_err = None;
    for release in list {
        if release.get("draft").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        match select(release) {
            Ok(found) => return Ok(found),
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err
        .map(|e| format!("{e} (looked through the most recent releases)"))
        .unwrap_or_else(|| "GitHub returned no releases".to_string()))
}

/// Longest thinking of the models below, in tokens: under half a minute on a CPU.
const THINK_TOKENS: u32 = 300;

/// Qwen3.5 often thinks until the context is full and then has no room left for an answer, even
/// for "What is the capital of Korea?". Qwen3 4B never did in the same test, so it is not limited.
/// An engine that does not know the limit ignores it.
fn overthinks(model: &str) -> bool {
    model.to_ascii_lowercase().contains("qwen3.5")
}

/// The vision/audio projector that belongs to `model`: one named after the
/// model, `mmproj.gguf`, or the single projector of a downloaded repo folder.
pub fn mmproj_for_model(model: &Path) -> Option<PathBuf> {
    let dir = model.parent()?;
    let stem = model.file_stem()?.to_string_lossy().to_lowercase();
    let mut found: Vec<(String, PathBuf)> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_lowercase();
            (name.ends_with(".gguf") && name.contains("mmproj")).then(|| (name, e.path()))
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    let repo_folder = dir
        .file_name()
        .map(|n| n.to_string_lossy().contains("__"))
        .unwrap_or(false);
    found
        .iter()
        .find(|(n, _)| n.contains(&stem) || n == "mmproj.gguf")
        .or_else(|| if repo_folder { found.first() } else { None })
        .map(|(_, p)| p.clone())
}



/// Picks the Windows x64 Vulkan build from a GitHub release JSON.
pub fn select_asset(release: &Value) -> Result<ReleaseAsset, String> {
    let assets = release
        .get("assets")
        .and_then(Value::as_array)
        .ok_or("release JSON has no assets")?;
    for a in assets {
        let name = a.get("name").and_then(Value::as_str).unwrap_or("");
        let lower = name.to_lowercase();
        if lower.starts_with("llama-") && lower.contains("-bin-win-vulkan-x64") && lower.ends_with(".zip")
        {
            return Ok(ReleaseAsset {
                name: name.to_string(),
                url: a
                    .get("browser_download_url")
                    .and_then(Value::as_str)
                    .ok_or("asset has no download URL")?
                    .to_string(),
                size: a.get("size").and_then(Value::as_u64).unwrap_or(0),
                sha256: a
                    .get("digest")
                    .and_then(Value::as_str)
                    .and_then(|d| d.strip_prefix("sha256:"))
                    .map(str::to_string),
            });
        }
    }
    Err("No win-vulkan-x64 llama.cpp asset found in this release".to_string())
}

/// Extracts a llama.cpp release ZIP flat into `dest` (zip-slip safe). Any common
/// top-level folder above `llama-server.exe` is stripped.
pub fn extract_runtime_zip(zip_path: &Path, dest: &Path) -> Result<usize, String> {
    extract_zip_around(zip_path, dest, SERVER_EXE)
}

/// Extracts the folder of `zip_path` that holds `exe_name` (flattened into `dest`).
/// It is unpacked next to `dest` first, so a bad ZIP or a full disk leaves the installed
/// files untouched.
pub fn extract_zip_around(zip_path: &Path, dest: &Path, exe_name: &str) -> Result<usize, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("cannot open ZIP: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("not a valid ZIP: {e}"))?;

    let mut prefix: Option<PathBuf> = None;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if let Some(p) = entry.enclosed_name() {
            if p.file_name().map(|n| n.eq_ignore_ascii_case(exe_name)).unwrap_or(false) {
                prefix = Some(p.parent().map(Path::to_path_buf).unwrap_or_default());
                break;
            }
        }
    }
    let prefix = prefix.ok_or_else(|| format!("the ZIP does not contain {exe_name}"))?;

    let sibling = |suffix: &str| PathBuf::from(format!("{}.{suffix}", dest.display()));
    let (staging, old) = (sibling("staging"), sibling("old"));
    // Leftovers of an interrupted run.
    let _ = std::fs::remove_dir_all(&staging);
    let _ = std::fs::remove_dir_all(&old);
    let result = unpack(&mut archive, &prefix, &staging)
        .and_then(|files| swap_in(&staging, dest, &old, files, exe_name));
    let _ = std::fs::remove_dir_all(&staging);
    result
}

/// Writes the entries under `prefix` into `dir` and returns their relative paths.
fn unpack(
    archive: &mut zip::ZipArchive<std::fs::File>,
    prefix: &Path,
    dir: &Path,
) -> Result<Vec<PathBuf>, String> {
    let mut files: Vec<PathBuf> = Vec::new();
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        // `enclosed_name` rejects absolute paths and `..` components.
        let Some(rel) = entry.enclosed_name() else {
            continue;
        };
        let Ok(rel) = rel.strip_prefix(prefix) else {
            continue;
        };
        let target = dir.join(rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = std::fs::File::create(&target)
            .map_err(|e| format!("cannot write {}: {e}", target.display()))?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        if !files.iter().any(|f| f == rel) {
            files.push(rel.to_path_buf());
        }
    }
    Ok(files)
}

/// Moves the unpacked `files` into `dest`, which keeps its other content (the llama.cpp folder
/// also holds whisper and geniex-bench). `exe_name` leaves first and arrives last, so an
/// interrupted swap never looks installed; a file that cannot be moved puts the old ones back.
fn swap_in(
    staging: &Path,
    dest: &Path,
    old: &Path,
    mut files: Vec<PathBuf>,
    exe_name: &str,
) -> Result<usize, String> {
    files.sort_by_key(|f| f.file_name().is_some_and(|n| n.eq_ignore_ascii_case(exe_name)));
    let move_file = |from: PathBuf, to: PathBuf| -> std::io::Result<()> {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(from, to)
    };
    let mut saved = Vec::new();
    let mut placed = Vec::new();
    let moved = (|| {
        for rel in files.iter().rev() {
            if dest.join(rel).is_file() {
                move_file(dest.join(rel), old.join(rel))?;
                saved.push(rel);
            }
        }
        for rel in &files {
            move_file(staging.join(rel), dest.join(rel))?;
            placed.push(rel);
        }
        Ok::<_, std::io::Error>(())
    })();
    if let Err(e) = moved {
        for rel in placed {
            let _ = std::fs::remove_file(dest.join(rel));
        }
        for rel in saved.into_iter().rev() {
            let _ = move_file(old.join(rel), dest.join(rel));
        }
        return Err(format!(
            "cannot replace the files in {} (is one of them in use?): {e}",
            dest.display()
        ));
    }
    // A DLL that is still loaded cannot be deleted yet; the next import clears it.
    let _ = std::fs::remove_dir_all(old);
    Ok(files.len())
}

#[async_trait]
impl InferenceBackend for X64CompatAdapter {
    fn badge(&self, _req: &ChatRequest) -> String {
        BADGE.to_string()
    }

    async fn ensure_ready(&self, req: &ChatRequest) -> Result<(), String> {
        let exe = self.runtime_dir.join(SERVER_EXE);
        if !exe.is_file() {
            return Err(format!(
                "RUNTIME_MISSING: llama-server.exe not found in {}. Use First-Run Setup to download or import it.",
                self.runtime_dir.display()
            ));
        }
        let model_path = self.resolve_model(&req.model)?;

        let mut slot = self.running.lock().await;
        if let Some(r) = slot.as_mut() {
            let alive = matches!(r.child.try_wait(), Ok(None));
            if alive && r.model_path == model_path && r.n_ctx == req.n_ctx && r.device == req.device {
                return Ok(());
            }
            // Model / context / device changed (or the process died): graceful restart.
            self.stop_locked(&mut slot).await;
        }

        let device = req.device;
        let (ngl, gpus) = self.resolve_device(device).await?;
        let mmproj = self.mmproj_for(&model_path);
        if let Some(mmproj) = &mmproj {
            (self.log)("llama-server", &format!("using projector {}", mmproj.display()));
        }
        let out_of_memory = Arc::new(AtomicBool::new(false));
        let log: LogSink = {
            let (log, seen, memory) = (self.log.clone(), out_of_memory.clone(), self.memory.clone());
            Arc::new(move |source, line| {
                if is_own_poll(line) {
                    return;
                }
                memory.feed(line);
                if is_out_of_memory(line) {
                    seen.store(true, Ordering::Relaxed);
                }
                log(source, line);
            })
        };

        let log_args = self.installed_log_args().await;
        let kept_chats = kept_chats_mib(hardware::total_ram_bytes());
        let mut failure = String::new();
        for (attempt, offload) in Self::offload_plans(device, ngl, &gpus, mmproj.is_some()).into_iter().enumerate() {
            let split = attempt > 0;
            out_of_memory.store(false, Ordering::Relaxed);
            self.memory.reset();
            let port = free_port()?;
            let mut cmd = Command::new(&exe);
            cmd.current_dir(&self.runtime_dir)
                .arg("-m")
                .arg(&model_path)
                .args(["--host", "127.0.0.1", "--port", &port.to_string()])
                .args(["-c", &req.n_ctx.to_string()])
                .args(["-b", BATCH_TOKENS])
                .args(&offload)
                .args(&log_args)
                .arg("--metrics")
                .env(KEPT_CHATS_ENV, kept_chats.to_string());
            if let Some(mmproj) = &mmproj {
                cmd.arg("--mmproj").arg(mmproj);
                // Older llama.cpp builds put the projector on the first GPU, not on `--device`.
                if let Some(gpu) = gpus.first() {
                    cmd.env("MTMD_BACKEND_DEVICE", gpu);
                }
            }

            (self.log)(
                "llama-server",
                &format!(
                    "starting {} on 127.0.0.1:{port} (ctx={}, {}, up to {kept_chats} MiB for earlier chats)",
                    model_path.file_name().unwrap_or_default().to_string_lossy(),
                    req.n_ctx,
                    match (split, ngl, device) {
                        (true, ..) => "layers split between GPU and CPU to fit".to_string(),
                        (false, 0, ComputeDevice::Auto) => "ngl=0, CPU-safe: no discrete GPU".to_string(),
                        (false, _, ComputeDevice::Auto) => format!("ngl={ngl}"),
                        (false, ..) => format!("only on the {}, {}", device.label(), offload.join(" ")),
                    }
                ),
            );
            let mut child = spawn_managed(cmd, "llama-server", log.clone())?;
            let health = format!("http://127.0.0.1:{port}/health");
            match wait_http_ready(&self.client, &health, &mut child, Duration::from_secs(180), false).await {
                Ok(()) => {
                    (self.log)("llama-server", "ready");
                    *slot = Some(Running {
                        child,
                        port,
                        model_path,
                        n_ctx: req.n_ctx,
                        device,
                        split,
                    });
                    return Ok(());
                }
                Err(e) => {
                    stop_child(&mut child).await;
                    // A server that is still alive after the whole wait is not retried.
                    let exited = e.starts_with("process exited early");
                    failure = e;
                    if !exited {
                        break;
                    }
                }
            }
        }
        // The last lines of a process that has just exited may still be in the pipe.
        tokio::time::sleep(Duration::from_millis(300)).await;
        if !gpus.is_empty() {
            let label = device.label();
            return Err(if out_of_memory.load(Ordering::Relaxed) {
                format!("DEVICE_OUT_OF_MEMORY: This model does not fit in the memory of the {label}. Set Compute device to Automatic or choose a smaller model.")
            } else {
                format!("DEVICE_FAILED: The model did not start on the {label}. Set Compute device to Automatic. ({failure})")
            });
        }
        if out_of_memory.load(Ordering::Relaxed) {
            return Err("OUT_OF_MEMORY: This model is too large for the memory of this PC. Choose a smaller model.".into());
        }
        Err(format!("llama-server did not become ready: {failure}"))
    }

    async fn stream_chat(
        &self,
        req: &ChatRequest,
        sink: ChunkSink<'_>,
        cancel: Arc<Notify>,
    ) -> Result<(), String> {
        let port = {
            let slot = self.running.lock().await;
            slot.as_ref().map(|r| r.port).ok_or("llama-server is not running")?
        };
        let started = Instant::now();
        if !self.finish_read_ahead(req, &cancel).await {
            return sink(StreamChunk { done: true, engine_badge: BADGE.to_string(), ..Default::default() });
        }
        // The user waited for this too, so it belongs to the time to the first token.
        let waited = started.elapsed().as_millis() as u64;
        let mut sink = |mut chunk: StreamChunk| {
            chunk.ttft_ms = chunk.ttft_ms.map(|ms| ms + waited);
            sink(chunk)
        };
        stream_chat_completions(
            &self.client,
            &Self::chat_url(port),
            None,
            Value::Object(Self::chat_body(req)),
            BADGE,
            &mut sink,
            cancel,
        )
        .await
    }

    async fn shutdown(&self) {
        let mut slot = self.running.lock().await;
        self.stop_locked(&mut slot).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adapter(tmp: &Path) -> X64CompatAdapter {
        X64CompatAdapter::with_dirs(tmp.join("rt"), tmp.join("models"), Arc::new(|_, _| {}))
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("geniex-studio-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn selects_vulkan_asset_and_digest() {
        let rel = json!({"assets":[
            {"name":"llama-b1-bin-win-cpu-x64.zip","browser_download_url":"u1","size":1},
            {"name":"llama-b1-bin-win-vulkan-x64.zip","browser_download_url":"u2","size":9,"digest":"sha256:abcd"},
        ]});
        let a = select_asset(&rel).unwrap();
        assert_eq!(a.url, "u2");
        assert_eq!(a.sha256.as_deref(), Some("abcd"));
        assert!(select_asset(&json!({"assets":[]})).is_err());
    }

    #[test]
    fn skips_releases_without_binaries_and_drafts() {
        // Shape seen on ggml-org/llama.cpp: a semver release with no binaries sits first,
        // the bNNNN pre-releases carry the ZIPs.
        let releases = json!([
            {"tag_name":"v1.2.0","assets":[{"name":"nightly-tag.txt","browser_download_url":"t","size":0}]},
            {"tag_name":"b9","draft":true,"assets":[
                {"name":"llama-b9-bin-win-vulkan-x64.zip","browser_download_url":"draft","size":1,"digest":"sha256:d"}]},
            {"tag_name":"b8","prerelease":true,"assets":[
                {"name":"llama-b8-bin-win-vulkan-x64.zip","browser_download_url":"good","size":3,"digest":"sha256:abc"}]},
            {"tag_name":"b7","assets":[
                {"name":"llama-b7-bin-win-vulkan-x64.zip","browser_download_url":"older","size":3}]},
        ]);
        let a = first_release_with(&releases, select_asset).unwrap();
        assert_eq!((a.url.as_str(), a.sha256.as_deref()), ("good", Some("abc")));
        // A single release object (the old `/releases/latest` shape) still works.
        let one = json!({"assets":[{"name":"llama-b1-bin-win-vulkan-x64.zip","browser_download_url":"u","size":1}]});
        assert_eq!(first_release_with(&one, select_asset).unwrap().url, "u");
        // Nothing usable anywhere: a readable error, not a panic.
        let none = json!([{"assets":[]}, {"assets":[{"name":"nightly-tag.txt","browser_download_url":"t"}]}]);
        let err = first_release_with(&none, select_asset).unwrap_err();
        assert!(err.contains("win-vulkan-x64") && err.contains("most recent releases"), "{err}");
        assert!(first_release_with(&json!([]), select_asset).unwrap_err().contains("no releases"));
    }

    #[test]
    fn igpu_defaults_to_cpu_and_dgpu_to_offload() {
        let adapter = |name: &str, discrete: bool| DxCoreAdapterInfo {
            name: name.into(),
            kind: "GPU".into(),
            is_hardware: true,
            supports_compute: true,
            supports_graphics: true,
            is_discrete_gpu: discrete,
            is_integrated_gpu: !discrete,
            dedicated_mb: None,
            luid: None,
            driver_version: None,
        };
        assert_eq!(X64CompatAdapter::default_ngl(&[adapter("Intel(R) UHD Graphics", false)]), 0);
        assert_eq!(X64CompatAdapter::default_ngl(&[adapter("AMD Radeon(TM) Graphics", false)]), 0);
        assert_eq!(X64CompatAdapter::default_ngl(&[]), 0);
        assert_eq!(
            X64CompatAdapter::default_ngl(&[adapter("Intel(R) UHD Graphics", false), adapter("NVIDIA GeForce RTX 3060", true)]),
            99
        );
    }

    #[test]
    fn cpu_mode_keeps_everything_off_the_gpu() {
        assert_eq!(X64CompatAdapter::offload_args(0, &[], false), ["-ngl", "0", "--device", "none"]);
        assert_eq!(
            X64CompatAdapter::offload_args(0, &[], true),
            ["-ngl", "0", "--device", "none", "--no-mmproj-offload"]
        );
        assert_eq!(X64CompatAdapter::offload_args(99, &[], true), ["-ngl", "99"]);
    }

    #[test]
    fn a_graphics_card_gets_a_second_try_that_lets_llama_cpp_fit_the_model() {
        let auto = ComputeDevice::Auto;
        let plans = X64CompatAdapter::offload_plans(auto, 99, &[], true);
        assert_eq!(plans.len(), 2);
        assert_eq!(plans[0], ["-ngl", "99"]);
        assert!(plans[1].is_empty());
        // CPU mode has nothing to fall back to, and must never drop `--device none`.
        for device in [auto, ComputeDevice::Cpu] {
            assert_eq!(X64CompatAdapter::offload_plans(device, 0, &[], true), [X64CompatAdapter::offload_args(0, &[], true)]);
        }
    }

    #[test]
    fn a_picked_gpu_runs_the_whole_model_or_nothing() {
        for device in [ComputeDevice::Dgpu, ComputeDevice::Igpu] {
            let plans = X64CompatAdapter::offload_plans(device, 99, &["Vulkan1".into()], true);
            assert_eq!(plans, [["-ngl", "99", "--device", "Vulkan1"]]);
        }
        let two = X64CompatAdapter::offload_args(99, &["Vulkan0".into(), "Vulkan2".into()], false);
        assert_eq!(two, ["-ngl", "99", "--device", "Vulkan0,Vulkan2"]);
    }

    #[tokio::test]
    async fn the_npu_is_refused_and_the_cpu_needs_no_probe() {
        let a = adapter(&std::env::temp_dir().join("geniex-studio-no-runtime"));
        assert_eq!(a.resolve_device(ComputeDevice::Cpu).await, Ok((0, vec![])));
        assert!(a.resolve_device(ComputeDevice::Npu).await.unwrap_err().starts_with("DEVICE_UNAVAILABLE"));
    }

    #[tokio::test]
    async fn a_chat_waits_only_for_the_reading_it_can_use() {
        let a = adapter(&std::env::temp_dir().join("geniex-studio-no-runtime"));
        let chat = |reply: &str| -> ChatRequest {
            serde_json::from_value(json!({
                "model": "m", "prompt": "and then?",
                "history": [{ "role": "user", "content": "hi" }, { "role": "assistant", "content": reply }]
            }))
            .unwrap()
        };
        let read = |millis: u64| {
            let done = Arc::new(AtomicBool::new(false));
            let flag = done.clone();
            let task = tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(millis)).await;
                flag.store(true, Ordering::Relaxed);
            });
            *a.read_ahead.lock().unwrap() = Some(ReadAhead { history: history_id(&chat("yo").history), task });
            done
        };
        let stop = Notify::new();

        let done = read(50);
        assert!(a.finish_read_ahead(&chat("yo"), &stop).await);
        assert!(done.load(Ordering::Relaxed), "the next question needs it");

        let started = Instant::now();
        let done = read(60_000);
        assert!(a.finish_read_ahead(&chat("another chat"), &stop).await);
        assert!(!done.load(Ordering::Relaxed) && started.elapsed() < Duration::from_secs(30));

        read(60_000);
        stop.notify_one();
        assert!(!a.finish_read_ahead(&chat("yo"), &stop).await, "Stop works while it waits");
        assert!(a.finish_read_ahead(&chat("yo"), &stop).await, "nothing is left to wait for");
    }

    #[test]
    fn recognises_llama_cpp_out_of_memory_lines() {
        for line in [
            "ggml_vulkan: vk::Device::allocateMemory: ErrorOutOfDeviceMemory",
            "llama_model_load: error loading model: unable to allocate Vulkan0 buffer",
        ] {
            assert!(is_out_of_memory(line), "{line}");
        }
        assert!(!is_out_of_memory("llama_model_load: error loading model: invalid magic"));
    }

    #[test]
    fn keeps_earlier_chats_in_a_small_part_of_the_ram() {
        const GIB: u64 = 1024 * 1024 * 1024;
        assert_eq!([8, 16, 32, 64].map(|gb| kept_chats_mib(gb * GIB)), [256, 512, 1024, 1024]);
        // 0 would switch it off, so it is never 0, even when the RAM size is not known.
        assert_eq!(kept_chats_mib(0), 128);
    }

    #[test]
    fn asks_for_buffer_sizes_only_where_level_4_is_not_debug() {
        let new = "-lv,   --verbosity N   Set the verbosity threshold. Values:\n   - 3: info\n   - 4: trace (more info)\n   - 5: debug\n";
        assert_eq!(log_args(new), ["-lv", "4"]);
        assert!(log_args("   - 3: info\n   - 4: debug\n").is_empty());
        assert!(log_args("").is_empty());
    }

    #[test]
    fn leaves_the_app_s_own_polling_out_of_the_log() {
        assert!(is_own_poll("0.16.005.112 I srv  log_server_r: done request: GET /metrics 127.0.0.1 200"));
        assert!(!is_own_poll("0.16.005.112 I srv  log_server_r: done request: POST /v1/chat/completions 127.0.0.1 200"));
    }

    #[test]
    fn limits_thinking_only_when_it_is_on_and_the_model_overdoes_it() {
        let budget = |model: &str, think: bool| {
            let req = serde_json::from_value(json!({ "model": model, "prompt": "hi", "enableThink": think })).unwrap();
            X64CompatAdapter::chat_body(&req).get("thinking_budget_tokens").cloned()
        };
        let big = "local-gguf/unsloth__Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_0.gguf";
        assert_eq!(budget(big, true), Some(json!(THINK_TOKENS)));
        assert_eq!(budget(big, false), None);
        assert_eq!(budget("local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf", true), None);
    }

    #[test]
    fn zip_import_strips_prefix_and_blocks_traversal() {
        let tmp = temp_dir("zip");
        let zip_path = tmp.join("rt.zip");
        {
            let f = std::fs::File::create(&zip_path).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let opt = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            w.start_file("build/bin/llama-server.exe", opt).unwrap();
            w.write_all(b"exe").unwrap();
            w.start_file("build/bin/ggml-vulkan.dll", opt).unwrap();
            w.write_all(b"dll").unwrap();
            w.start_file("../evil.txt", opt).unwrap();
            w.write_all(b"evil").unwrap();
            w.finish().unwrap();
        }
        let a = adapter(&tmp);
        let n = extract_runtime_zip(&zip_path, a.runtime_dir()).unwrap();
        assert_eq!(n, 2);
        assert!(a.runtime_ready());
        assert!(a.runtime_dir().join("ggml-vulkan.dll").is_file());
        assert!(!tmp.join("evil.txt").exists() && !tmp.join("rt").join("evil.txt").exists());

        let bad = tmp.join("bad.zip");
        {
            let mut w = zip::ZipWriter::new(std::fs::File::create(&bad).unwrap());
            w.start_file("readme.txt", zip::write::SimpleFileOptions::default()).unwrap();
            w.finish().unwrap();
        }
        assert!(extract_runtime_zip(&bad, &tmp.join("rt2")).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn a_failed_import_keeps_the_old_runtime_whole() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = temp_dir("swap");
        let rt = tmp.join("rt");
        std::fs::create_dir_all(rt.join("whisper")).unwrap();
        for f in ["llama-server.exe", "ggml.dll", "whisper/keep.txt"] {
            std::fs::write(rt.join(f), b"old").unwrap();
        }
        let zip_path = tmp.join("new.zip");
        {
            let mut w = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
            for f in ["llama-server.exe", "ggml.dll"] {
                w.start_file(f, zip::write::SimpleFileOptions::default()).unwrap();
                w.write_all(b"new").unwrap();
            }
            w.finish().unwrap();
        }
        let read = |f: &str| std::fs::read(rt.join(f)).unwrap();

        // Shared for reading only: like a file in use, it cannot be renamed.
        let lock = std::fs::OpenOptions::new().read(true).share_mode(1).open(rt.join("ggml.dll")).unwrap();
        assert!(extract_runtime_zip(&zip_path, &rt).is_err());
        assert_eq!((read("llama-server.exe"), read("ggml.dll")), (b"old".to_vec(), b"old".to_vec()));
        drop(lock);

        assert_eq!(extract_runtime_zip(&zip_path, &rt).unwrap(), 2);
        assert_eq!((read("llama-server.exe"), read("ggml.dll")), (b"new".to_vec(), b"new".to_vec()));
        assert_eq!(read("whisper/keep.txt"), b"old");
        assert!(!tmp.join("rt.staging").exists() && !tmp.join("rt.old").exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolves_ggufs_and_ignores_projectors() {
        let tmp = temp_dir("gguf");
        let a = adapter(&tmp);
        std::fs::create_dir_all(a.models_dir()).unwrap();
        std::fs::write(a.models_dir().join("Qwen3-4B-Q4_0.gguf"), b"x").unwrap();
        std::fs::write(a.models_dir().join("mmproj-Qwen3-4B-Q4_0.gguf"), b"x").unwrap();
        let list = a.list_ggufs();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, "local-gguf/Qwen3-4B-Q4_0.gguf");
        assert!(a.resolve_model("local-gguf/Qwen3-4B-Q4_0.gguf").is_ok());
        assert!(a.resolve_model("Qwen/qwen3-4b-q4_0").is_ok());
        assert!(a.mmproj_for(&a.resolve_model("local-gguf/Qwen3-4B-Q4_0.gguf").unwrap()).is_some());
        assert!(a.resolve_model("nope/missing").unwrap_err().contains("No GGUF"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
