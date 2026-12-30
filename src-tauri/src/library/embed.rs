//! The search model, which turns a text into numbers that stand for its meaning. It runs in a
//! llama-server of its own beside the one for chats, on the CPU, and only while it is needed.

use crate::runtime::backend::LogSink;
use crate::runtime::x64_compat::{install_release, ReleaseAsset};
use crate::runtime::ProgressSink;
use crate::runtime::proc::{free_port, local_client, spawn_managed, stop_child, wait_http_ready};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::sync::{Mutex, MutexGuard, Notify};

/// Found the right passage for 127 of 130 questions; seven others, newer or smaller, for 85 to 122.
/// Google's Gemma terms apply, so the user agrees to them before the download.
pub const REPO: &str = "ggml-org/embeddinggemma-300M-qat-q4_0-GGUF";
pub const FILE: &str = "embeddinggemma-300M-qat-Q4_0.gguf";

const SERVER_EXE: &str = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };
/// The recent releases, newest first, as in `x64_compat`.
const RELEASES_API: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=20";
/// Longer texts are cut; passages hardly ever are longer.
const TOKENS: &str = "1024";
/// About 400 MB are given back when nobody asks for this long.
const IDLE: Duration = Duration::from_secs(120);

struct Running {
    child: Child,
    port: u16,
    used: Instant,
}

/// Where the program that runs the search model comes from.
pub enum Engine {
    /// The one the chats use, which the user installs apart from the search model.
    OfChats(PathBuf),
    /// One of its own in this folder, which comes and goes with the search model. On Snapdragon the
    /// chats run in GenieX, and that (0.14) has no way to ask a model for the meaning of a text.
    Own(PathBuf),
}

pub struct Embedder {
    engine: Engine,
    model: PathBuf,
    log: LogSink,
    client: reqwest::Client,
    running: Mutex<Option<Running>>,
}

/// Keeps the engine closed for as long as it lives.
pub struct Closed<'a>(#[allow(dead_code)] MutexGuard<'a, Option<Running>>);

pub fn for_question(text: &str) -> String {
    format!("task: search result | query: {text}")
}

pub fn for_passage(title: &str, head: &str, body: &str) -> String {
    format!("title: {title} | text: {head}\n{body}")
}

impl Embedder {
    pub fn new(engine: Engine, model: PathBuf, log: LogSink) -> Self {
        Self { engine, model, log, client: local_client(), running: Mutex::new(None) }
    }

    pub fn model(&self) -> &PathBuf {
        &self.model
    }

    fn engine_dir(&self) -> &Path {
        match &self.engine {
            Engine::OfChats(dir) | Engine::Own(dir) => dir,
        }
    }

    pub fn has_engine(&self) -> bool {
        self.engine_dir().join(SERVER_EXE).is_file()
    }

    /// The engine is missing and does not come with the search model.
    pub fn waits_for_engine(&self) -> bool {
        matches!(self.engine, Engine::OfChats(_)) && !self.has_engine()
    }

    pub fn is_installed(&self) -> bool {
        self.has_engine() && self.has_model()
    }

    /// Downloads the engine if it is to come with the search model and is not there yet.
    pub async fn obtain_engine(&self, progress: ProgressSink<'_>, cancel: Arc<Notify>) -> Result<(), String> {
        let Engine::Own(dir) = &self.engine else { return Ok(()) };
        if self.has_engine() {
            return Ok(());
        }
        let (files, _) = install_release(RELEASES_API, select_arm64, SERVER_EXE, dir, progress, cancel).await?;
        (self.log)("my-documents", &format!("llama.cpp for the search model installed ({files} files)"));
        Ok(())
    }

    /// Removes the search model, and the engine that came with it.
    pub fn remove(&self) -> Result<(), String> {
        let gone = |done: std::io::Result<()>| match done {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
        gone(std::fs::remove_file(&self.model))?;
        match &self.engine {
            Engine::Own(dir) => gone(std::fs::remove_dir_all(dir)),
            Engine::OfChats(_) => Ok(()),
        }
    }

    pub fn has_model(&self) -> bool {
        self.model.is_file()
    }

    pub async fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let mut slot = self.running.lock().await;
        let port = self.ready(&mut slot).await?;
        let mut out = Vec::new();
        match self.request(port, texts).await {
            Ok(vectors) => out = vectors,
            // One text that is too long fails all of them.
            Err(_) => {
                for text in texts {
                    out.push(self.shortened(port, text).await?);
                }
            }
        }
        if let Some(running) = slot.as_mut() {
            running.used = Instant::now();
        }
        Ok(out)
    }

    async fn shortened(&self, port: u16, text: &str) -> Result<Vec<f32>, String> {
        let mut chars: Vec<char> = text.chars().collect();
        loop {
            let part: String = chars.iter().collect();
            match self.request(port, &[part]).await {
                Ok(mut vectors) => return Ok(vectors.remove(0)),
                Err(_) if chars.len() > 200 => chars.truncate(chars.len() * 2 / 3),
                Err(e) => return Err(e),
            }
        }
    }

    async fn request(&self, port: u16, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let request = self.client.post(format!("http://127.0.0.1:{port}/v1/embeddings")).json(&json!({ "input": texts }));
        let answer = async { request.timeout(Duration::from_secs(120)).send().await?.error_for_status()?.json::<Value>().await };
        let answer = answer.await.map_err(|e| format!("the search model did not answer: {}", e.without_url()))?;
        let vectors: Vec<Vec<f32>> = answer["data"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|d| d["embedding"].as_array().into_iter().flatten().filter_map(|x| x.as_f64().map(|x| x as f32)).collect())
            .collect();
        let sound = vectors.len() == texts.len() && vectors.iter().all(|v| v.iter().any(|x| *x != 0.0));
        sound.then_some(vectors).ok_or_else(|| "the search model gave no result".to_string())
    }

    async fn ready(&self, slot: &mut Option<Running>) -> Result<u16, String> {
        if let Some(running) = slot.as_mut() {
            if matches!(running.child.try_wait(), Ok(None)) {
                return Ok(running.port);
            }
            *slot = None;
        }
        if !self.is_installed() {
            return Err("the search model is not installed".into());
        }
        // Half of the cores, so that the PC stays usable.
        let threads = sysinfo::System::new_all().physical_core_count().unwrap_or(4).div_ceil(2).clamp(2, 6);
        let port = free_port()?;
        let mut cmd = Command::new(self.engine_dir().join(SERVER_EXE));
        cmd.current_dir(self.engine_dir())
            .arg("-m")
            .arg(&self.model)
            .args(["--embedding", "--host", "127.0.0.1", "--port", &port.to_string()])
            .args(["-c", TOKENS, "-b", TOKENS, "-ub", TOKENS, "-np", "1", "-t", &threads.to_string()])
            // An integrated GPU belongs to the chat model.
            .args(["-ngl", "0", "--device", "none"]);
        // What it prints is not logged: it could be about the documents.
        let mut child = spawn_managed(cmd, "search-model", Arc::new(|_, _| {}))?;
        be_considerate(&child);
        let health = format!("http://127.0.0.1:{port}/health");
        if let Err(e) = wait_http_ready(&self.client, &health, &mut child, Duration::from_secs(60), false).await {
            stop_child(&mut child).await;
            return Err(format!("the search model did not start: {e}"));
        }
        (self.log)("my-documents", &format!("search model started on 127.0.0.1:{port} ({threads} threads)"));
        *slot = Some(Running { child, port, used: Instant::now() });
        Ok(port)
    }

    pub async fn stop_if_idle(&self) {
        let Ok(mut slot) = self.running.try_lock() else { return };
        if slot.as_ref().is_some_and(|r| r.used.elapsed() > IDLE) {
            self.stop(&mut slot).await;
        }
    }

    /// Ends the engine, which cannot be replaced or deleted while it runs.
    pub async fn close(&self) -> Closed<'_> {
        let mut slot = self.running.lock().await;
        self.stop(&mut slot).await;
        Closed(slot)
    }

    async fn stop(&self, slot: &mut Option<Running>) {
        if let Some(mut running) = slot.take() {
            stop_child(&mut running.child).await;
            (self.log)("my-documents", "search model stopped");
        }
    }
}

/// The Windows build for the CPU of a Snapdragon PC. Its GPU gave garbled replies, and the NPU
/// belongs to the chat model.
fn select_arm64(release: &Value) -> Result<ReleaseAsset, String> {
    let assets = release["assets"].as_array().ok_or("release JSON has no assets")?;
    assets
        .iter()
        .find(|a| a["name"].as_str().is_some_and(|n| n.starts_with("llama-") && n.ends_with("-bin-win-cpu-arm64.zip")))
        .and_then(ReleaseAsset::from_json)
        .ok_or_else(|| "No win-cpu-arm64 llama.cpp asset found in this release".to_string())
}

/// Lets every other program go first.
fn be_considerate(child: &Child) {
    #[cfg(windows)]
    if let Some(handle) = child.raw_handle() {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::Threading::{SetPriorityClass, BELOW_NORMAL_PRIORITY_CLASS};
        // SAFETY: the handle belongs to `child`, which is borrowed here.
        let _ = unsafe { SetPriorityClass(HANDLE(handle), BELOW_NORMAL_PRIORITY_CLASS) };
    }
    #[cfg(not(windows))]
    let _ = child;
}

/// True when the PC runs on its battery.
pub fn on_battery() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        let mut status = SYSTEM_POWER_STATUS::default();
        // SAFETY: `status` is valid for writing. 0 is "not plugged in", 255 "not known".
        unsafe { GetSystemPowerStatus(&mut status) }.is_ok() && status.ACLineStatus == 0
    }
    #[cfg(not(windows))]
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn embedder(name: &str, engine: impl Fn(PathBuf) -> Engine) -> (PathBuf, Embedder) {
        let dir = std::env::temp_dir().join(format!("geniex-embed-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("engine")).unwrap();
        let embedder = Embedder::new(engine(dir.join("engine")), dir.join(FILE), Arc::new(|_, _| {}));
        (dir, embedder)
    }

    #[test]
    fn takes_the_build_for_the_cpu_of_a_snapdragon_pc() {
        let asset = |name: &str| json!({ "name": name, "browser_download_url": name, "size": 1, "digest": "sha256:ab" });
        let release = json!({ "assets": [
            asset("llama-b1-bin-win-cpu-x64.zip"),
            asset("cudart-llama-bin-win-cpu-arm64.zip"),
            asset("llama-b1-bin-win-opencl-adreno-arm64.zip"),
            asset("llama-b1-bin-win-cpu-arm64.zip"),
        ]});
        let found = select_arm64(&release).unwrap();
        assert_eq!((found.name.as_str(), found.sha256.as_deref()), ("llama-b1-bin-win-cpu-arm64.zip", Some("ab")));
        assert!(select_arm64(&json!({ "assets": [asset("llama-b1-bin-win-cpu-x64.zip")] })).is_err());
    }

    #[test]
    fn an_engine_of_its_own_comes_and_goes_with_the_search_model() {
        let (dir, e) = embedder("own", Engine::Own);
        assert!(!e.waits_for_engine() && !e.is_installed());
        std::fs::write(dir.join(FILE), "model").unwrap();
        assert!(!e.is_installed(), "the model alone does nothing");
        std::fs::write(dir.join("engine").join(SERVER_EXE), "engine").unwrap();
        assert!(e.is_installed());
        e.remove().unwrap();
        assert!(!dir.join(FILE).exists() && !dir.join("engine").exists());
        e.remove().unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_engine_of_the_chats_is_left_alone() {
        let (dir, e) = embedder("chats", Engine::OfChats);
        assert!(e.waits_for_engine());
        std::fs::write(dir.join("engine").join(SERVER_EXE), "engine").unwrap();
        std::fs::write(dir.join(FILE), "model").unwrap();
        assert!(!e.waits_for_engine() && e.is_installed());
        e.remove().unwrap();
        assert!(!e.waits_for_engine() && !e.is_installed());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
