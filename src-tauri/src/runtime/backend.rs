use super::device::ComputeDevice;
use super::StreamChunk;
use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::sync::Arc;
use tokio::sync::Notify;

/// Sink for runtime log lines (forwarded to the console drawer).
pub type LogSink = Arc<dyn Fn(&str, &str) + Send + Sync>;

/// Receives stream chunks. Returning `Err` aborts the stream (e.g. the window closed).
pub type ChunkSink<'a> = &'a mut (dyn FnMut(StreamChunk) -> Result<(), String> + Send);

#[derive(Debug, Clone, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMessage {
    pub role: String,
    pub content: String,
    /// Data URLs of the pictures the message was sent with.
    #[serde(default)]
    pub images: Vec<String>,
}

/// An OpenAI `content` array: the text, then the pictures.
fn image_parts(text: &str, images: &[String]) -> Vec<Value> {
    let mut parts = vec![json!({ "type": "text", "text": text })];
    parts.extend(images.iter().map(|url| json!({ "type": "image_url", "image_url": { "url": url } })));
    parts
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub model: String,
    pub prompt: String,
    #[serde(default)]
    pub history: Vec<HistoryMessage>,
    /// Base64 Data URLs (`data:image/png;base64,...`). Never `file://`.
    #[serde(default)]
    pub images: Vec<String>,
    /// Base64 audio Data URLs (`data:audio/wav;base64,...`), for models with a native audio encoder.
    #[serde(default)]
    pub audios: Vec<String>,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default = "default_n_ctx")]
    pub n_ctx: u32,
    /// UI power mode: "burst" | "balanced" | "efficiency".
    #[serde(default = "default_power")]
    pub power_mode: String,
    /// Where the model must run. The remote host decides this itself and ignores it.
    #[serde(default)]
    pub device: ComputeDevice,
    #[serde(default = "default_true")]
    pub enable_think: bool,
    /// Cap on generated tokens (`max_tokens`); the Arena sets it so runs stay comparable.
    #[serde(default)]
    pub max_tokens: Option<u32>,
}

fn default_temperature() -> f32 {
    0.7
}
fn default_n_ctx() -> u32 {
    4096
}
fn default_power() -> String {
    "balanced".to_string()
}
fn default_true() -> bool {
    true
}

/// How an `input_audio` part carries its payload. `geniex serve` takes a path, URL or
/// Data URL in `data`; upstream `llama-server` wants raw base64 plus a `format`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioStyle {
    DataUrl,
    LlamaServer,
}

/// `data:audio/wav;base64,AAAA` -> (`AAAA`, `wav`).
pub fn split_audio_data_url(url: &str) -> Option<(&str, &'static str)> {
    let rest = url.strip_prefix("data:audio/")?;
    let (mime_tail, b64) = rest.split_once(";base64,")?;
    let format = match mime_tail {
        "wav" | "x-wav" | "wave" | "vnd.wave" => "wav",
        "mpeg" | "mp3" => "mp3",
        "flac" | "x-flac" => "flac",
        _ => return None,
    };
    (!b64.is_empty()).then_some((b64, format))
}

impl ChatRequest {
    /// Pictures in the whole request, replayed messages included.
    pub fn image_count(&self) -> usize {
        self.images.len() + self.history.iter().map(|m| m.images.len()).sum::<usize>()
    }

    /// OpenAI-compatible `messages`. Images become `image_url` parts with Data URLs.
    #[cfg(test)]
    pub fn openai_messages(&self) -> Value {
        self.openai_messages_with(AudioStyle::DataUrl)
    }

    pub fn openai_messages_with(&self, audio: AudioStyle) -> Value {
        let mut messages: Vec<Value> = self
            .history
            .iter()
            .map(|m| match m.images.is_empty() {
                true => json!({ "role": m.role, "content": m.content }),
                false => json!({ "role": m.role, "content": image_parts(&m.content, &m.images) }),
            })
            .collect();

        if self.images.is_empty() && self.audios.is_empty() {
            messages.push(json!({ "role": "user", "content": self.prompt }));
        } else {
            let mut parts = image_parts(&self.prompt, &self.images);
            for url in &self.audios {
                let input = match (audio, split_audio_data_url(url)) {
                    (AudioStyle::LlamaServer, Some((b64, format))) => json!({ "data": b64, "format": format }),
                    _ => json!({ "data": url }),
                };
                parts.push(json!({ "type": "input_audio", "input_audio": input }));
            }
            messages.push(json!({ "role": "user", "content": parts }));
        }
        Value::Array(messages)
    }

    /// Body shared by llama-server and `geniex serve` (OpenAI schema + usage/timings).
    pub fn openai_body(&self) -> Map<String, Value> {
        self.openai_body_with(AudioStyle::DataUrl)
    }

    pub fn openai_body_with(&self, audio: AudioStyle) -> Map<String, Value> {
        let mut body = Map::new();
        body.insert("model".into(), json!(self.model));
        body.insert("messages".into(), self.openai_messages_with(audio));
        body.insert("stream".into(), json!(true));
        body.insert("temperature".into(), json!(self.temperature));
        // Models from Qualcomm AI Hub come with a fixed seed, so without one of its own a question
        // that is asked again got the same reply, letter for letter.
        if self.temperature > 0.0 {
            body.insert("seed".into(), json!(rand::random::<u32>() >> 1));
        }
        if let Some(n) = self.max_tokens.filter(|n| *n > 0) {
            body.insert("max_tokens".into(), json!(n));
        }
        // Terminal chunk then carries `timings` + `usage` on both servers.
        body.insert("stream_options".into(), json!({ "include_usage": true }));
        body
    }

    /// GenieX HTP power profile for the UI mode (`cli` flag `--power-mode` values).
    pub fn geniex_power_mode(&self) -> &'static str {
        match self.power_mode.as_str() {
            "burst" => "burst",
            "efficiency" => "power_saver",
            _ => "balanced",
        }
    }
}

#[async_trait]
pub trait InferenceBackend: Send + Sync {
    /// Short engine name shown in the UI ("x64 Compat Engine", ...) for this request.
    fn badge(&self, req: &ChatRequest) -> String;

    /// Starts / switches the runtime so that `req.model` can be served.
    async fn ensure_ready(&self, req: &ChatRequest) -> Result<(), String>;

    /// Streams a completion, pushing chunks to `sink` until done, cancelled or failed.
    async fn stream_chat(
        &self,
        req: &ChatRequest,
        sink: ChunkSink<'_>,
        cancel: Arc<Notify>,
    ) -> Result<(), String>;

    /// Stops any child process owned by this backend.
    async fn shutdown(&self);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> ChatRequest {
        serde_json::from_value(json!({
            "model": "m", "prompt": "hi",
            "history": [{ "role": "assistant", "content": "yo" }],
            "images": ["data:image/png;base64,AAAA"]
        }))
        .unwrap()
    }

    #[test]
    fn max_tokens_is_sent_only_when_set() {
        let mut r = req();
        assert!(r.openai_body_with(AudioStyle::DataUrl).get("max_tokens").is_none());
        r.max_tokens = Some(64);
        assert_eq!(r.openai_body_with(AudioStyle::DataUrl)["max_tokens"], 64);
        r.max_tokens = Some(0);
        assert!(r.openai_body_with(AudioStyle::LlamaServer).get("max_tokens").is_none());
    }

    #[test]
    fn a_seed_goes_along_only_when_chance_plays_a_part() {
        let mut r = req();
        r.temperature = 0.4;
        let seeds: Vec<u64> = (0..4).map(|_| r.openai_body()["seed"].as_u64().unwrap()).collect();
        assert!(seeds.iter().any(|s| *s != seeds[0]), "{seeds:?}");
        assert!(seeds.iter().all(|s| *s <= i32::MAX as u64), "{seeds:?}");
        r.temperature = 0.0;
        assert!(r.openai_body().get("seed").is_none());
    }

    #[test]
    fn audio_parts_follow_each_servers_contract() {
        fn audio_part(msgs: &Value) -> Value {
            msgs.as_array().unwrap().last().unwrap()["content"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["type"] == "input_audio")
                .cloned()
                .expect("an input_audio part")
        }
        let mut r = req();
        r.audios = vec!["data:audio/wav;base64,UklGRg==".into()];
        let geniex = audio_part(&r.openai_messages());
        assert_eq!(geniex["input_audio"]["data"], "data:audio/wav;base64,UklGRg==");

        let llama = audio_part(&r.openai_messages_with(AudioStyle::LlamaServer));
        assert_eq!(llama["input_audio"]["data"], "UklGRg==");
        assert_eq!(llama["input_audio"]["format"], "wav");

        // An unparsable payload is passed through for the server to reject.
        r.audios = vec!["/some/path.wav".into()];
        let passthrough = audio_part(&r.openai_messages_with(AudioStyle::LlamaServer));
        assert_eq!(passthrough["input_audio"]["data"], "/some/path.wav");

        // Images and audio can share one message.
        let both = r.openai_messages();
        let parts = both.as_array().unwrap().last().unwrap()["content"].as_array().unwrap().clone();
        assert!(parts.iter().any(|p| p["type"] == "image_url") && parts.iter().any(|p| p["type"] == "input_audio"));
    }

    #[test]
    fn splits_audio_data_urls() {
        assert_eq!(split_audio_data_url("data:audio/wav;base64,AAA"), Some(("AAA", "wav")));
        assert_eq!(split_audio_data_url("data:audio/mpeg;base64,AAA"), Some(("AAA", "mp3")));
        assert_eq!(split_audio_data_url("data:audio/flac;base64,AAA"), Some(("AAA", "flac")));
        for bad in ["data:audio/ogg;base64,AAA", "data:image/png;base64,AAA", "data:audio/wav;base64,", "audio.wav"] {
            assert_eq!(split_audio_data_url(bad), None, "{bad}");
        }
    }

    #[test]
    fn replayed_messages_keep_their_pictures() {
        let mut r = req();
        r.images.clear();
        r.history = serde_json::from_value(json!([
            { "role": "user", "content": "look", "images": ["data:image/png;base64,BBBB"] },
            { "role": "assistant", "content": "a cat" }
        ]))
        .unwrap();
        assert_eq!(r.image_count(), 1);
        let m = r.openai_messages();
        assert_eq!(m[0]["content"][0]["text"], "look");
        assert_eq!(m[0]["content"][1]["image_url"]["url"], "data:image/png;base64,BBBB");
        assert_eq!(m[1]["content"], "a cat");
        assert_eq!(m[2]["content"], r.prompt.as_str());
    }

    #[test]
    fn images_become_data_url_parts() {
        let msgs = req().openai_messages();
        let last = &msgs[1]["content"];
        assert_eq!(last[0]["type"], "text");
        assert_eq!(last[1]["type"], "image_url");
        assert!(last[1]["image_url"]["url"].as_str().unwrap().starts_with("data:image/"));
    }

    #[test]
    fn body_requests_usage_and_defaults() {
        let body = req().openai_body();
        assert_eq!(body["stream"], true);
        assert_eq!(body["stream_options"]["include_usage"], true);
        assert_eq!(req().n_ctx, 4096);
        assert_eq!(req().geniex_power_mode(), "balanced");
        assert_eq!(req().device, ComputeDevice::Auto);
    }
}
