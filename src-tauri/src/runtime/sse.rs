//! OpenAI-compatible SSE client shared by every backend. Rust-side streaming
//! (instead of WebView2 `fetch`) keeps SSL-inspection proxies and CORS out of the way.

use super::backend::ChunkSink;
use super::StreamChunk;
use futures_util::StreamExt;
use serde_json::Value;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Notify;

/// Splits a raw byte stream into complete SSE lines. Bytes are buffered, so a
/// multi-byte UTF-8 character split across network chunks is never corrupted.
#[derive(Default)]
pub struct SseLineBuffer {
    buf: Vec<u8>,
}

impl SseLineBuffer {
    /// Returns the payload of every complete `data:` line contained so far.
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if let Some(rest) = line.strip_prefix("data:") {
                out.push(rest.trim_start().to_string());
            }
        }
        out
    }
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Timings {
    /// Prompt tokens actually processed; tokens served from the prompt cache are not counted.
    pub prompt_n: Option<usize>,
    pub prompt_per_second: Option<f64>,
    pub predicted_per_second: Option<f64>,
    pub predicted_n: Option<usize>,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct ParsedEvent {
    pub content: String,
    pub reasoning: String,
    pub timings: Option<Timings>,
    pub completion_tokens: Option<usize>,
    pub prompt_tokens: Option<usize>,
    /// The part of `prompt_tokens` that came from the engine's prompt cache.
    pub cached_tokens: Option<usize>,
    pub build: Option<String>,
    /// The engine stopped at a token limit (`finish_reason: "length"`), not at the end of the answer.
    pub truncated: bool,
}

/// Parses one SSE `data:` payload. `Ok(None)` means `[DONE]`.
pub fn parse_event(data: &str) -> Result<Option<ParsedEvent>, String> {
    let data = data.trim();
    if data == "[DONE]" {
        return Ok(None);
    }
    let v: Value =
        serde_json::from_str(data).map_err(|e| format!("invalid SSE JSON ({e}): {data}"))?;

    if let Some(err) = v.get("error") {
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| err.to_string());
        return Err(msg);
    }

    let mut ev = ParsedEvent::default();
    if let Some(delta) = v.pointer("/choices/0/delta") {
        if let Some(s) = delta.get("content").and_then(Value::as_str) {
            ev.content = s.to_string();
        }
        if let Some(s) = delta.get("reasoning_content").and_then(Value::as_str) {
            ev.reasoning = s.to_string();
        }
    }
    ev.truncated = v.pointer("/choices/0/finish_reason").and_then(Value::as_str) == Some("length");
    if let Some(t) = v.get("timings").filter(|t| t.is_object()) {
        ev.timings = Some(Timings {
            prompt_n: t.get("prompt_n").and_then(Value::as_u64).map(|n| n as usize),
            prompt_per_second: t.get("prompt_per_second").and_then(Value::as_f64),
            predicted_per_second: t.get("predicted_per_second").and_then(Value::as_f64),
            predicted_n: t
                .get("predicted_n")
                .and_then(Value::as_u64)
                .map(|n| n as usize),
        });
    }
    let usage = |name: &str| v.pointer(&format!("/usage/{name}")).and_then(Value::as_u64).map(|n| n as usize);
    ev.completion_tokens = usage("completion_tokens");
    // GenieX sends 0 for both when its runtime does not count the whole prompt.
    ev.prompt_tokens = usage("prompt_tokens").filter(|n| *n > 0);
    ev.cached_tokens = ev.prompt_tokens.and_then(|_| usage("prompt_tokens_details/cached_tokens"));
    ev.build = v.get("system_fingerprint").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    Ok(Some(ev))
}

/// Below this many processed prompt tokens, `prompt_per_second` is the time of one or two
/// forward passes, not a prefill rate: with the prompt cache serving all but one token,
/// llama.cpp reported "prefill" equal to the decode speed.
pub const MIN_PREFILL_TOKENS: usize = 8;

/// llama-server refuses a request that is longer than its context. The UI has its own words for
/// `CONTEXT_FULL`; every other failure keeps the server's text.
fn http_error(status: reqwest::StatusCode, url: &str, text: &str) -> String {
    let body: Value = serde_json::from_str(text).unwrap_or_default();
    let field = |name: &str| body.pointer(&format!("/error/{name}"));
    if field("type").and_then(Value::as_str) == Some("exceed_context_size_error") {
        let n = |name: &str| field(name).and_then(Value::as_u64).map_or("?".into(), |n| n.to_string());
        return format!(
            "CONTEXT_FULL: The message is too long for the context ({} tokens, limit {}). Shorten it or raise the context length.",
            n("n_prompt_tokens"),
            n("n_ctx"),
        );
    }
    format!("HTTP {status} from {url}: {}", text.trim())
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// POSTs `body` to `url` and relays the SSE response to `sink`.
/// Always ends with exactly one `done: true` chunk on `Ok`.
pub async fn stream_chat_completions(
    client: &reqwest::Client,
    url: &str,
    bearer: Option<&str>,
    body: Value,
    badge: &str,
    sink: ChunkSink<'_>,
    cancel: Arc<Notify>,
) -> Result<(), String> {
    let started = Instant::now();

    let mut request = client.post(url).json(&body);
    if let Some(token) = bearer {
        request = request.bearer_auth(token);
    }

    // Connecting can block for a long time while the server loads a model, so
    // cancellation must also be honoured here.
    let response = tokio::select! {
        r = request.send() => r.map_err(|e| format!("request to {url} failed: {e}"))?,
        _ = cancel.notified() => {
            return finish(sink, StreamChunk { engine_badge: badge.to_string(), ..Default::default() });
        }
    };

    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(http_error(status, url, &text));
    }

    let mut stream = response.bytes_stream();
    let mut lines = SseLineBuffer::default();
    let mut first_token_at: Option<Instant> = None;
    let mut ttft_ms: Option<u64> = None;
    let mut counted = 0usize;
    let mut final_timings: Option<Timings> = None;
    let mut usage_tokens: Option<usize> = None;
    let mut prompt_tokens: Option<usize> = None;
    let mut cached_tokens: Option<usize> = None;
    let mut engine_build: Option<String> = None;
    let mut truncated = false;

    'outer: loop {
        let next = tokio::select! {
            n = stream.next() => n,
            _ = cancel.notified() => break 'outer,
        };
        let Some(chunk) = next else { break };
        let bytes = chunk.map_err(|e| format!("stream interrupted: {e}"))?;

        for data in lines.push(&bytes) {
            let Some(ev) = parse_event(&data)? else {
                break 'outer;
            };

            truncated |= ev.truncated;
            if ev.timings.is_some() {
                final_timings = ev.timings.clone();
            }
            if ev.completion_tokens.is_some() {
                usage_tokens = ev.completion_tokens;
            }
            prompt_tokens = ev.prompt_tokens.or(prompt_tokens);
            cached_tokens = ev.cached_tokens.or(cached_tokens);
            engine_build = ev.build.clone().or(engine_build);
            if ev.content.is_empty() && ev.reasoning.is_empty() {
                continue;
            }

            let now = Instant::now();
            if first_token_at.is_none() {
                first_token_at = Some(now);
                ttft_ms = Some(now.duration_since(started).as_millis() as u64);
            }
            counted += 1;

            let elapsed = now
                .duration_since(first_token_at.unwrap_or(now))
                .as_secs_f64();
            let live_tps = (counted > 1 && elapsed > 0.0)
                .then(|| round1((counted - 1) as f64 / elapsed));

            sink(StreamChunk {
                token: ev.content,
                reasoning: ev.reasoning,
                done: false,
                ttft_ms,
                decode_tps: live_tps,
                prompt_tps: None,
                engine_badge: badge.to_string(),
                total_tokens: counted,
                ..Default::default()
            })?;
        }
    }

    let total = final_timings
        .as_ref()
        .and_then(|t| t.predicted_n)
        .or(usage_tokens)
        .unwrap_or(counted);
    let decode_tps = final_timings
        .as_ref()
        .and_then(|t| t.predicted_per_second)
        .map(round1)
        .or_else(|| {
            first_token_at.and_then(|t| {
                let s = t.elapsed().as_secs_f64();
                (counted > 1 && s > 0.0).then(|| round1((counted - 1) as f64 / s))
            })
        });
    let prompt_tps = final_timings
        .as_ref()
        .filter(|t| t.prompt_n.map_or(true, |n| n >= MIN_PREFILL_TOKENS))
        .and_then(|t| t.prompt_per_second)
        .map(round1);

    let read_tokens = final_timings.as_ref().and_then(|t| t.prompt_n);
    finish(
        sink,
        StreamChunk {
            ttft_ms,
            decode_tps,
            prompt_tps,
            engine_badge: badge.to_string(),
            total_tokens: total,
            prompt_tokens: prompt_tokens.or(read_tokens),
            cached_tokens,
            engine_build,
            truncated,
            ..Default::default()
        },
    )
}

fn finish(sink: ChunkSink<'_>, last: StreamChunk) -> Result<(), String> {
    sink(StreamChunk { done: true, ..last })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, Bytes};
    use axum::routing::post;
    use axum::Router;
    use serde_json::json;
    use std::convert::Infallible;

    #[test]
    fn line_buffer_handles_split_lines_and_utf8() {
        let mut b = SseLineBuffer::default();
        let full = "data: {\"a\":\"한\"}\n\ndata: [DONE]\n\n".as_bytes().to_vec();
        // Cut in the middle of the 3-byte "한" character.
        let cut = full.iter().position(|x| *x == 0xED).unwrap() + 1;
        assert!(b.push(&full[..cut]).is_empty());
        let out = b.push(&full[cut..]);
        assert_eq!(out, vec!["{\"a\":\"한\"}".to_string(), "[DONE]".to_string()]);
    }

    #[test]
    fn line_buffer_ignores_comments_and_crlf() {
        let mut b = SseLineBuffer::default();
        let out = b.push(b": keep-alive\r\nevent: x\r\ndata: {\"k\":1}\r\n\r\n");
        assert_eq!(out, vec!["{\"k\":1}".to_string()]);
    }

    #[test]
    fn parse_separates_reasoning_and_reads_timings() {
        let ev = parse_event(
            r#"{"choices":[{"delta":{"content":"hi","reasoning_content":"why"}}],
                "timings":{"prompt_per_second":120.5,"predicted_per_second":33.33,"predicted_n":42},
                "usage":{"completion_tokens":42}}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(ev.content, "hi");
        assert_eq!(ev.reasoning, "why");
        assert_eq!(ev.timings.unwrap().predicted_n, Some(42));
        assert_eq!((ev.prompt_tokens, ev.build), (None, None));
        assert_eq!(ev.completion_tokens, Some(42));
        assert_eq!(parse_event("[DONE]").unwrap(), None);
        assert!(parse_event(r#"{"error":{"message":"boom"}}"#).is_err());
    }

    async fn spawn_mock(parts: Vec<&'static str>) -> String {
        let app = Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let parts = parts.clone();
                async move {
                    let s = futures_util::stream::iter(
                        parts
                            .into_iter()
                            .map(|p| Ok::<Bytes, Infallible>(Bytes::from(p))),
                    );
                    axum::response::Response::builder()
                        .header("content-type", "text/event-stream")
                        .body(Body::from_stream(s))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        format!("http://{addr}/v1/chat/completions")
    }

    #[tokio::test]
    async fn relays_content_reasoning_and_final_timings() {
        let url = spawn_mock(vec![
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"think\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\nda",
            "ta: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n",
            "data: {\"choices\":[],\"timings\":{\"prompt_per_second\":99.94,\"predicted_per_second\":21.26,\"predicted_n\":7},\"usage\":{\"completion_tokens\":7}}\n\n",
            "data: [DONE]\n\n",
        ])
        .await;

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut chunks: Vec<StreamChunk> = Vec::new();
        let mut sink = |c: StreamChunk| {
            chunks.push(c);
            Ok(())
        };
        stream_chat_completions(
            &client,
            &url,
            None,
            json!({"stream": true}),
            "test-engine",
            &mut sink,
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();

        let text: String = chunks.iter().map(|c| c.token.as_str()).collect();
        let reasoning: String = chunks.iter().map(|c| c.reasoning.as_str()).collect();
        assert_eq!(text, "Hello");
        assert_eq!(reasoning, "think");

        let last = chunks.last().unwrap();
        assert!(last.done);
        assert_eq!(last.total_tokens, 7);
        assert_eq!(last.decode_tps, Some(21.3));
        assert_eq!(last.prompt_tps, Some(99.9));
        assert!(last.ttft_ms.is_some());
        assert_eq!(chunks.iter().filter(|c| c.done).count(), 1);
        assert!(!last.truncated);
    }

    #[test]
    fn the_last_event_has_the_prompt_size_and_the_build() {
        // Real llama-server b2566 output for a message whose start was still in its cache.
        let ev = parse_event(r#"{"choices":[],"model":"tiny.gguf","system_fingerprint":"b2566-252282aa","usage":{"completion_tokens":8,"prompt_tokens":10,"total_tokens":18,"prompt_tokens_details":{"cached_tokens":9}},"timings":{"cache_n":9,"prompt_n":1,"predicted_n":8}}"#).unwrap().unwrap();
        assert_eq!((ev.prompt_tokens, ev.cached_tokens), (Some(10), Some(9)));
        assert_eq!(ev.build.as_deref(), Some("b2566-252282aa"));
        // GenieX with a runtime that counts only what it read.
        let ev = parse_event(r#"{"choices":[],"system_fingerprint":"","usage":{"prompt_tokens":0,"prompt_tokens_details":{"cached_tokens":0}},"timings":{"prompt_n":25}}"#).unwrap().unwrap();
        assert_eq!((ev.prompt_tokens, ev.cached_tokens, ev.build), (None, None, None));
    }

    #[tokio::test]
    async fn a_reply_that_reached_the_token_limit_is_marked() {
        // Real llama-server output when the context is full in the middle of a reply.
        let url = spawn_mock(vec![
            "data: {\"choices\":[{\"finish_reason\":null,\"index\":0,\"delta\":{\"content\":\"6\"}}]}\n\n",
            "data: {\"choices\":[{\"finish_reason\":\"length\",\"index\":0,\"delta\":{}}],\"timings\":{\"prompt_n\":25,\"predicted_n\":487}}\n\n",
            "data: [DONE]\n\n",
        ])
        .await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut chunks: Vec<StreamChunk> = Vec::new();
        let mut sink = |c: StreamChunk| {
            chunks.push(c);
            Ok(())
        };
        stream_chat_completions(&client, &url, None, json!({"stream": true}), "e", &mut sink, Arc::new(Notify::new()))
            .await
            .unwrap();
        assert_eq!(chunks.iter().map(|c| c.truncated).collect::<Vec<_>>(), [false, true]);
        assert!(!parse_event(r#"{"choices":[{"finish_reason":"stop","delta":{}}]}"#).unwrap().unwrap().truncated);
    }

    #[test]
    fn a_request_longer_than_the_context_is_named() {
        let bad = reqwest::StatusCode::BAD_REQUEST;
        let real = r#"{"error":{"code":400,"message":"request (8025 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":8025,"n_ctx":4096}}"#;
        let err = http_error(bad, "http://x", real);
        assert!(err.starts_with("CONTEXT_FULL: ") && err.contains("8025 tokens, limit 4096"), "{err}");
        let other = r#"{"error":{"code":400,"message":"bad image","type":"invalid_request_error"}}"#;
        assert!(http_error(bad, "http://x", other).contains("bad image"));
    }

    #[tokio::test]
    async fn a_prompt_served_from_the_cache_reports_no_prefill_rate() {
        // Real geniex (llama.cpp) final chunk when 33 of 34 prompt tokens came from the cache.
        let url = spawn_mock(vec![
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n",
            "data: {\"choices\":[],\"timings\":{\"prompt_n\":1,\"prompt_ms\":48.1,\"prompt_per_second\":20.78,\"predicted_n\":32,\"predicted_per_second\":20.42},\"usage\":{\"completion_tokens\":32,\"prompt_tokens\":34,\"prompt_tokens_details\":{\"cached_tokens\":33}}}\n\n",
            "data: [DONE]\n\n",
        ])
        .await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut chunks: Vec<StreamChunk> = Vec::new();
        let mut sink = |c: StreamChunk| {
            chunks.push(c);
            Ok(())
        };
        stream_chat_completions(&client, &url, None, json!({"stream": true}), "e", &mut sink, Arc::new(Notify::new()))
            .await
            .unwrap();
        let last = chunks.last().unwrap();
        assert_eq!(last.prompt_tps, None);
        assert_eq!(last.decode_tps, Some(20.4));

        // A prompt processed in full keeps its prefill rate.
        let ev = parse_event(r#"{"choices":[],"timings":{"prompt_n":37,"prompt_per_second":349.86}}"#).unwrap().unwrap();
        assert_eq!(ev.timings.unwrap().prompt_n, Some(37));
    }

    #[tokio::test]
    async fn http_errors_are_reported() {
        let app = Router::new().route(
            "/x",
            post(|| async { (axum::http::StatusCode::SERVICE_UNAVAILABLE, "Loading model") }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut sink = |_c: StreamChunk| Ok(());
        let err = stream_chat_completions(
            &client,
            &format!("http://{addr}/x"),
            None,
            json!({}),
            "e",
            &mut sink,
            Arc::new(Notify::new()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("503") && err.contains("Loading model"), "{err}");
    }
}
