pub mod advanced;
pub mod aihub;
pub mod aihub_cloud;
pub mod caps;
pub mod device;
pub mod backend;
pub mod geniex_cli;
pub mod geniex_local;
pub mod geniex_mock;
pub mod geniex_remote;
pub mod gguf_convert;
pub mod job;
pub mod proc;
pub mod remote_host;
pub mod sse;
pub mod stt;
pub mod x64_compat;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalogEntry {
    pub id: String,
    pub display_name: String,
    pub category: String, // "aihub" | "gguf" | "local"
    pub lane: String,     // "QAIRT NPU" | "QNN EP 2.x" | "Shared GGUF" | "Offline Bundle"
    pub capabilities: Vec<String>,
    pub est_ram_gb: f32,
    pub installed: bool,
}

/// One message pushed to the frontend over a Tauri IPC `Channel`.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamChunk {
    /// Answer text delta.
    pub token: String,
    /// Reasoning (`delta.reasoning_content`) delta, kept separate from the answer.
    pub reasoning: String,
    pub done: bool,
    pub ttft_ms: Option<u64>,
    pub decode_tps: Option<f64>,
    pub prompt_tps: Option<f64>,
    pub engine_badge: String,
    pub total_tokens: usize,
    /// Last chunk only: tokens of the whole prompt, and how many of them the engine still had
    /// from the message before and did not read again.
    pub prompt_tokens: Option<usize>,
    pub cached_tokens: Option<usize>,
    /// Last chunk only: the engine's build, such as `b2566-252282aa`.
    pub engine_build: Option<String>,
    /// Set on the terminal chunk when the reply ran out of room before it was finished.
    pub truncated: bool,
    /// Set on the terminal chunk when the stream was cut short by an error.
    pub error: Option<String>,
}

/// Progress of a long-running install/download/import, streamed to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub stage: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub message: String,
}

/// Progress callback shared by every transfer.
pub type ProgressSink<'a> = &'a (dyn Fn(InstallProgress) + Send + Sync);
