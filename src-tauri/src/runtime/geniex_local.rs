//! `GeniexLocalAdapter` (Windows on Snapdragon): drives an installed `geniex` CLI.
//!
//! Contract verified against qualcomm/GenieX sources:
//! * every CLI call passes `--skip-update`;
//! * `geniex serve` listens on `127.0.0.1:18181` and has no auth of its own;
//! * `/health` and `/status` bypass the global inference lock, whereas `/v1/*`
//!   (including `/v1/models`) is serialised behind it, so polling must NEVER
//!   touch `/v1/*` while a completion is streaming;
//! * `messages: []` pre-loads a model without generating (warm-up).

use super::backend::{ChatRequest, ChunkSink, InferenceBackend, LogSink};
use super::device::ComputeDevice;
use super::proc::{local_client, spawn_managed, stop_child, strip_ansi, wait_http_ready};
use super::sse::stream_chat_completions;
use crate::hardware;
use crate::telemetry::memory::{EngineMemory, MemoryTracker};
use crate::telemetry::ServeStatus;
use async_trait::async_trait;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::sync::{Mutex, Notify};

pub const GENIEX_PORT: u16 = 18181;
pub const BADGE: &str = "GenieX Local · Hexagon NPU";
const CPU_BADGE: &str = "GenieX Local · CPU";

fn badge_for(device: ComputeDevice) -> &'static str {
    if device == ComputeDevice::Cpu { CPU_BADGE } else { BADGE }
}

/// `/health` misses tolerated before a child that has not exited is replaced.
const HEALTH_ATTEMPTS: u32 = 3;

/// Whether the child this app started is still usable. A busy server can miss a probe, and
/// dropping a live child kills it mid-generation.
async fn child_still_serving<F: std::future::Future<Output = bool>>(
    child: &mut Child,
    mut probe: impl FnMut() -> F,
) -> bool {
    for _ in 0..HEALTH_ATTEMPTS {
        if !matches!(child.try_wait(), Ok(None)) {
            break;
        }
        if probe().await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    false
}

/// The line `geniex serve` prints for each of this app's own status requests:
/// `[GIN] 2026/12/29 - 12:22:08 | 200 | 1ms | 127.0.0.1 | GET "/health"`. Three every two seconds
/// would push everything else out of the log within the hour.
fn is_status_poll(line: &str) -> bool {
    line.starts_with("[GIN]") && ["/health", "/status", "/metrics"].iter().any(|p| line.contains(&format!("\"{p}\"")))
}

/// Keeps conversations out of the log. At `info` and `debug` GenieX writes whole requests and
/// prompts to its log, so of those levels only the lines llama.cpp itself printed are shown.
/// Warnings, errors and lines without a level pass.
#[derive(Default)]
struct LogFilter {
    /// The last line with a level was dropped; what follows without one is the rest of it.
    dropping: bool,
}

impl LogFilter {
    fn passes(&mut self, line: &str) -> bool {
        if is_status_poll(line) {
            return false;
        }
        // `Dec 28 21:59:01.123 INF chat.go:121 ...`
        let level = line.split_whitespace().take(4).find(|w| matches!(*w, "DBG" | "INF" | "WRN" | "ERR"));
        if let Some(level) = level {
            self.dropping = matches!(level, "DBG" | "INF") && !line.contains(":ggml_to_geniex_log]");
        }
        !self.dropping
    }
}

pub struct GeniexLocalAdapter {
    log: LogSink,
    client: reqwest::Client,
    running: Mutex<Option<Child>>,
    warmed_model: Mutex<Option<String>>,
    advanced: std::sync::Mutex<super::advanced::AdvancedOptions>,
    /// Device of the last request; a `geniex serve` started for Remote Host keeps it.
    device: std::sync::Mutex<ComputeDevice>,
    memory: MemoryTracker,
    last_chat: LastChat,
}

/// GenieX CLI 0.14.0 fails ("Multimodal generation failed", -201201) when it gets the same chat with
/// a picture in an earlier message twice in a row, whatever the seed, and goes on failing until it
/// gets another one. A space at the end of the question is enough to make it another one.
#[derive(Default)]
pub struct LastChat(std::sync::Mutex<u64>);

impl LastChat {
    /// `req` as it can be sent after the request before it.
    pub fn unlike<'a>(&self, req: &'a ChatRequest) -> Cow<'a, ChatRequest> {
        let id = |prompt: &str| {
            let mut h = DefaultHasher::new();
            (&req.model, &req.history, prompt).hash(&mut h);
            h.finish()
        };
        let mut last = self.0.lock().unwrap();
        let before = std::mem::replace(&mut *last, id(&req.prompt));
        if before != *last || req.history.iter().all(|m| m.images.is_empty()) {
            return Cow::Borrowed(req);
        }
        let prompt = format!("{} ", req.prompt);
        *last = id(&prompt);
        Cow::Owned(ChatRequest { prompt, ..req.clone() })
    }
}

/// Request body for any `geniex serve` endpoint (local or remote).
pub fn geniex_body(req: &ChatRequest) -> Value {
    let mut body = req.openai_body();
    body.insert("power_mode".into(), json!(req.geniex_power_mode()));
    body.insert("nctx".into(), json!(req.n_ctx));
    body.insert("enable_think".into(), json!(req.enable_think));
    // Splits <think> output into `delta.reasoning_content` (also GenieX's default).
    body.insert("reasoning_format".into(), json!("deepseek"));
    Value::Object(body)
}

impl GeniexLocalAdapter {
    pub fn new(log: LogSink) -> Self {
        Self {
            log,
            client: local_client(),
            running: Mutex::new(None),
            warmed_model: Mutex::new(None),
            advanced: std::sync::Mutex::new(Default::default()),
            device: std::sync::Mutex::new(ComputeDevice::Auto),
            memory: MemoryTracker::default(),
            last_chat: LastChat::default(),
        }
    }

    /// Applies new power-user options. They are process-wide, so a `geniex serve` that this
    /// app started is stopped and comes back with the new flags on the next request.
    pub async fn set_advanced(&self, opts: super::advanced::AdvancedOptions) -> Result<bool, String> {
        super::advanced::build(&opts)?;
        let changed = {
            let mut cur = self.advanced.lock().unwrap();
            let changed = *cur != opts;
            *cur = opts;
            changed
        };
        if !changed {
            return Ok(false);
        }
        let mut slot = self.running.lock().await;
        let restarted = if let Some(mut child) = slot.take() {
            stop_child(&mut child).await;
            true
        } else {
            false
        };
        *self.warmed_model.lock().await = None;
        Ok(restarted)
    }

    /// Everything `geniex serve` is started with besides the fixed flags.
    fn serve_extras(&self) -> Result<super::advanced::ServeExtras, String> {
        let device = *self.device.lock().unwrap();
        Ok(super::advanced::with_device(super::advanced::build(&self.advanced())?, device))
    }

    /// Switches the device. It is process-wide, so a server started with other flags is stopped
    /// and the next `ensure_server` starts it again.
    async fn set_device(&self, device: ComputeDevice) -> Result<(), String> {
        if matches!(device, ComputeDevice::Dgpu | ComputeDevice::Igpu) {
            return Err(device.unavailable());
        }
        let before = self.serve_extras()?;
        *self.device.lock().unwrap() = device;
        if self.serve_extras()? != before {
            drop(self.pause().await);
        }
        Ok(())
    }

    /// Stops `geniex serve` and keeps it from starting again while the returned guard is held.
    pub async fn pause(&self) -> tokio::sync::MutexGuard<'_, Option<Child>> {
        let mut slot = self.running.lock().await;
        if let Some(mut child) = slot.take() {
            stop_child(&mut child).await;
        }
        *self.warmed_model.lock().await = None;
        slot
    }

    /// Startup: restores the saved options without touching any process.
    pub fn load_advanced(&self, opts: super::advanced::AdvancedOptions) {
        if super::advanced::build(&opts).is_ok() {
            *self.advanced.lock().unwrap() = opts;
        }
    }

    pub fn advanced(&self) -> super::advanced::AdvancedOptions {
        self.advanced.lock().unwrap().clone()
    }

    /// PID of the `geniex serve` this app started, if it is running.
    pub async fn serve_pid(&self) -> Option<u32> {
        self.running.lock().await.as_ref().and_then(|c| c.id())
    }

    /// Memory the loaded model set aside, or why it is not known. `None` without a model.
    pub async fn engine_memory(&self, status: Option<&ServeStatus>) -> Option<Result<EngineMemory, String>> {
        let model = status?.models.iter().find(|m| m.state != "loading")?;
        if !model.runtime.eq_ignore_ascii_case("llama_cpp") {
            return Some(Err("models from Qualcomm AI Hub do not report their memory".into()));
        }
        if self.serve_pid().await.is_none() {
            return Some(Err("geniex serve was started by another program, so its log cannot be read".into()));
        }
        Some(self.memory.snapshot().ok_or_else(|| {
            if self.advanced().detailed_log {
                "this GenieX version does not print its buffer sizes".to_string()
            } else {
                "turn on \"Detailed engine log\" under Advanced to read it".to_string()
            }
        }))
    }

    pub fn serve_port() -> u16 {
        GENIEX_PORT
    }

    pub fn find_exe() -> Option<PathBuf> {
        hardware::find_geniex_binary().map(PathBuf::from)
    }

    fn base() -> String {
        format!("http://127.0.0.1:{GENIEX_PORT}")
    }

    /// Lock-free liveness probe (`200` ok, `503` = up but loading a model).
    pub async fn server_alive(&self) -> bool {
        match self
            .client
            .get(format!("{}/health", Self::base()))
            .timeout(Duration::from_secs(2))
            .send()
            .await
        {
            Ok(r) => {
                let up = r.status().is_success() || r.status().as_u16() == 503;
                // Read to the end, or the connection cannot be reused by the next probe.
                let _ = r.bytes().await;
                up
            }
            Err(_) => false,
        }
    }

    /// `GET /status` (lock-free): loaded models, state, idle time.
    pub async fn status(&self) -> Result<Value, String> {
        self.client
            .get(format!("{}/status", Self::base()))
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .map_err(|e| format!("geniex serve is not reachable: {e}"))?
            .json()
            .await
            .map_err(|e| e.to_string())
    }

    /// `geniex list --format json --skip-update` → models already in the local cache.
    pub async fn list_models(&self) -> Result<Vec<Value>, String> {
        let exe = Self::find_exe().ok_or("geniex CLI not found")?;
        let mut cmd = Command::new(exe);
        cmd.args(["list", "--format", "json", "--skip-update"])
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        let out = tokio::time::timeout(Duration::from_secs(30), cmd.output())
            .await
            .map_err(|_| "geniex list timed out".to_string())?
            .map_err(|e| format!("failed to run geniex list: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "geniex list failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        let v: Value = serde_json::from_slice(&out.stdout)
            .map_err(|e| format!("geniex list returned invalid JSON: {e}"))?;
        Ok(v.as_array().cloned().unwrap_or_default())
    }

    /// Starts `geniex serve` unless something already answers on the port.
    pub async fn ensure_server(&self) -> Result<(), String> {
        let exe = Self::find_exe().ok_or_else(|| {
            "RUNTIME_MISSING: geniex CLI not found (PATH or %LOCALAPPDATA%\\GenieX CLI\\geniex.exe). \
             Install GenieX CLI on this Snapdragon device."
                .to_string()
        })?;

        let mut slot = self.running.lock().await;
        if let Some(child) = slot.as_mut() {
            if child_still_serving(child, || self.server_alive()).await {
                return Ok(());
            }
            // Wait until it is gone, so the probe below cannot take it for another server.
            stop_child(child).await;
            *slot = None;
            *self.warmed_model.lock().await = None;
        }
        if self.server_alive().await {
            (self.log)("geniex", "reusing an already running geniex serve");
            return Ok(());
        }

        let extras = self.serve_extras()?;
        let mut cmd = Command::new(&exe);
        cmd.args(&extras.global_args)
            .args(["serve", "--skip-update", "--metrics", "--host"])
            .arg(format!("127.0.0.1:{GENIEX_PORT}"))
            .args(&extras.serve_args)
            .envs(extras.env.iter().cloned());
        if !extras.global_args.is_empty() || !extras.serve_args.is_empty() {
            (self.log)("geniex", &super::advanced::command_preview(&exe, GENIEX_PORT, &extras));
        }
        (self.log)("geniex", &format!("starting {} serve on 127.0.0.1:{GENIEX_PORT}", exe.display()));
        // A new process has no model loaded.
        *self.warmed_model.lock().await = None;
        self.memory.reset();
        let log: LogSink = {
            let (log, memory) = (self.log.clone(), self.memory.clone());
            let filter = std::sync::Mutex::new(LogFilter::default());
            Arc::new(move |source, line| {
                let line = strip_ansi(line);
                memory.feed(&line);
                if filter.lock().unwrap().passes(&line) {
                    log(source, &line);
                }
            })
        };
        let mut child = spawn_managed(cmd, "geniex", log)?;
        let health = format!("{}/health", Self::base());
        if let Err(e) =
            wait_http_ready(&self.client, &health, &mut child, Duration::from_secs(60), true).await
        {
            stop_child(&mut child).await;
            return Err(format!("geniex serve did not start: {e}"));
        }
        *slot = Some(child);
        Ok(())
    }

    /// `messages: []` makes the server load the model without generating.
    async fn warm_up(&self, req: &ChatRequest) -> Result<(), String> {
        {
            let warmed = self.warmed_model.lock().await;
            if warmed.as_deref() == Some(req.model.as_str()) {
                return Ok(());
            }
        }
        (self.log)("geniex", &format!("warm-up: loading {}", req.model));
        let resp = self
            .client
            .post(format!("{}/v1/chat/completions", Self::base()))
            .timeout(Duration::from_secs(600))
            .json(&json!({
                "model": req.model,
                "messages": [],
                "nctx": req.n_ctx,
                "power_mode": req.geniex_power_mode(),
            }))
            .send()
            .await
            .map_err(|e| format!("warm-up request failed: {e}"))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "GenieX could not load \"{}\" (HTTP {status}): {}. If the model is not cached yet, run `geniex pull` for it first (geniex serve never auto-pulls).",
                req.model,
                text.trim()
            ));
        }
        *self.warmed_model.lock().await = Some(req.model.clone());
        (self.log)("geniex", "warm-up complete");
        Ok(())
    }
}

#[async_trait]
impl InferenceBackend for GeniexLocalAdapter {
    fn badge(&self, req: &ChatRequest) -> String {
        badge_for(req.device).to_string()
    }

    async fn ensure_ready(&self, req: &ChatRequest) -> Result<(), String> {
        self.set_device(req.device).await?;
        self.ensure_server().await?;
        // A server another program started runs on a device this app can neither see nor change.
        if req.device != ComputeDevice::Auto && self.running.lock().await.is_none() {
            return Err("DEVICE_UNAVAILABLE: geniex serve was started by another program, so its device cannot be changed here. Close it, or set Compute device to Automatic.".into());
        }
        self.warm_up(req).await
    }

    async fn stream_chat(
        &self,
        req: &ChatRequest,
        sink: ChunkSink<'_>,
        cancel: Arc<Notify>,
    ) -> Result<(), String> {
        stream_chat_completions(
            &self.client,
            &format!("{}/v1/chat/completions", Self::base()),
            None,
            geniex_body(&self.last_chat.unlike(req)),
            badge_for(req.device),
            sink,
            cancel,
        )
        .await
    }

    async fn shutdown(&self) {
        if let Some(mut child) = self.running.lock().await.take() {
            stop_child(&mut child).await;
        }
        *self.warmed_model.lock().await = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn a_missed_probe_does_not_drop_a_live_child() {
        let mut child = Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut probes = 0;
        let second_answers = || {
            probes += 1;
            std::future::ready(probes == 2)
        };
        assert!(child_still_serving(&mut child, second_answers).await);
        assert!(!child_still_serving(&mut child, || std::future::ready(false)).await);
        stop_child(&mut child).await;
        assert!(!child_still_serving(&mut child, || std::future::ready(true)).await, "it has exited");
    }

    #[tokio::test]
    async fn the_device_of_the_request_reaches_the_command_line() {
        let a = GeniexLocalAdapter::new(Arc::new(|_, _| {}));
        assert!(a.serve_extras().unwrap().serve_args.is_empty());
        a.set_device(ComputeDevice::Cpu).await.unwrap();
        assert_eq!(a.serve_extras().unwrap().serve_args, ["--compute", "cpu"]);
        assert!(a.set_device(ComputeDevice::Igpu).await.unwrap_err().starts_with("DEVICE_UNAVAILABLE"));
        assert_eq!(a.serve_extras().unwrap().serve_args, ["--compute", "cpu"], "a refused device changes nothing");
        a.set_device(ComputeDevice::Auto).await.unwrap();
        assert!(a.serve_extras().unwrap().serve_args.is_empty());
    }

    #[test]
    fn the_log_never_shows_the_conversation() {
        let mut f = LogFilter::default();
        assert!(f.passes("starting geniex serve"));
        assert!(!f.passes(r#"Dec 28 21:59:01.123 INF chat.go:121 ChatCompletions param="{Messages:[secret]}""#));
        assert!(!f.passes("Dec 28 21:59:01.200 DBG ml.go:271 [ML] [vlm.cpp:463:apply_chat_template] result text: <|im_start|>user"));
        assert!(!f.passes("secret, second line of the prompt"));
        assert!(f.passes("Dec 28 21:59:01.300 DBG ml.go:271 [ML] [sdk/plugins/llama_cpp/src/plugin.cpp:83:ggml_to_geniex_log] load_tensors:         HTP0 model buffer size =  2100.00 MiB"));
        assert!(f.passes("Dec 28 21:59:02.000 ERR chat.go:125 Failed to resolve model paths model=x"));
        assert!(f.passes("a line without a level after it"));
    }

    #[test]
    fn the_log_leaves_out_the_apps_own_status_requests() {
        let mut f = LogFilter::default();
        assert!(!f.passes(r#"[GIN] 2026/12/29 - 12:22:08 | 200 |            0s |       127.0.0.1 | GET      "/health""#));
        assert!(!f.passes(r#"[GIN] 2026/12/29 - 12:21:52 | 503 |            0s |       127.0.0.1 | GET      "/status""#));
        assert!(f.passes(r#"[GIN] 2026/12/29 - 12:22:01 | 200 |    8.8772916s |       127.0.0.1 | POST     "/v1/chat/completions""#));
        assert!(f.passes("a line that names /health"));
    }

    #[test]
    fn the_label_says_cpu_when_the_cpu_was_picked() {
        assert_eq!(badge_for(ComputeDevice::Cpu), "GenieX Local · CPU");
        assert_eq!(badge_for(ComputeDevice::Auto), BADGE);
        assert_eq!(badge_for(ComputeDevice::Npu), BADGE);
    }

    #[tokio::test]
    async fn says_why_the_memory_is_unknown() {
        let a = GeniexLocalAdapter::new(Arc::new(|_, _| {}));
        let status = |runtime: &str| {
            crate::telemetry::parse_status(&json!({"alive":true,"models":[{"id":"m","runtime":runtime,"device":"HTP0","state":"idle"}]}))
        };
        assert!(a.engine_memory(None).await.is_none());
        assert!(a.engine_memory(Some(&status("qairt"))).await.unwrap().unwrap_err().contains("AI Hub"));
        assert!(a.engine_memory(Some(&status("llama_cpp"))).await.unwrap().unwrap_err().contains("another program"));
    }

    #[test]
    fn a_picture_chat_is_never_sent_twice_in_a_row() {
        let chat = |prompt: &str, images: Value| -> ChatRequest {
            serde_json::from_value(json!({
                "model": "m", "prompt": prompt,
                "history": [{ "role": "user", "content": "look", "images": images }, { "role": "assistant", "content": "a cat" }]
            }))
            .unwrap()
        };
        let last = LastChat::default();
        let sent = |req: &ChatRequest| last.unlike(req).prompt.clone();
        let photo = chat("left?", json!(["data:image/png;base64,AAAA"]));
        assert_eq!([sent(&photo), sent(&photo), sent(&photo)], ["left?", "left? ", "left?"]);
        assert_eq!(sent(&chat("right?", json!(["data:image/png;base64,AAAA"]))), "right?");
        assert_eq!(sent(&photo), "left?");
        // Without a picture the engine takes the same chat again.
        let text = chat("left?", json!([]));
        assert_eq!([sent(&text), sent(&text)], ["left?", "left?"]);
    }

    #[test]
    fn body_carries_geniex_controls() {
        let req: ChatRequest = serde_json::from_value(json!({
            "model": "m", "prompt": "p", "powerMode": "efficiency", "nCtx": 8192, "enableThink": false
        }))
        .unwrap();
        let b = geniex_body(&req);
        assert_eq!(b["power_mode"], "power_saver");
        assert_eq!(b["nctx"], 8192);
        assert_eq!(b["enable_think"], false);
        assert_eq!(b["reasoning_format"], "deepseek");
        assert_eq!(b["stream_options"]["include_usage"], true);
    }
}
