//! `GeniexRemoteAdapter`: talks to a `geniex serve` on another machine, either
//! through a WoS device running GenieX Studio's Remote Host Mode (PIN -> Bearer)
//! or through an SSH port-forward to a loopback `geniex serve` (no PIN).

use super::backend::{ChatRequest, ChunkSink, InferenceBackend, LogSink};
use super::geniex_local::{geniex_body, LastChat};
use super::proc::local_client;
use super::sse::stream_chat_completions;
use async_trait::async_trait;
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, Notify};

pub const BADGE: &str = "Remote GenieX · Hexagon NPU";

#[derive(Clone)]
struct Connection {
    base_url: String,
    token: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub connected: bool,
    pub base_url: Option<String>,
    pub authenticated: bool,
}

pub struct GeniexRemoteAdapter {
    log: LogSink,
    // LAN / SSH-forward targets are reached directly, not via the corporate proxy.
    client: reqwest::Client,
    conn: Mutex<Option<Connection>>,
    last_chat: LastChat,
}

pub fn normalize_url(input: &str) -> Result<String, String> {
    let t = input.trim().trim_end_matches('/');
    if t.is_empty() {
        return Err("Remote URL is empty".to_string());
    }
    let with_scheme = if t.starts_with("http://") || t.starts_with("https://") {
        t.to_string()
    } else {
        format!("http://{t}")
    };
    reqwest::Url::parse(&with_scheme).map_err(|e| format!("invalid URL: {e}"))?;
    Ok(with_scheme)
}

impl GeniexRemoteAdapter {
    pub fn new(log: LogSink) -> Self {
        Self {
            log,
            client: local_client(),
            conn: Mutex::new(None),
            last_chat: LastChat::default(),
        }
    }

    pub async fn info(&self) -> RemoteInfo {
        match self.conn.lock().await.as_ref() {
            Some(c) => RemoteInfo {
                connected: true,
                base_url: Some(c.base_url.clone()),
                authenticated: c.token.is_some(),
            },
            None => RemoteInfo {
                connected: false,
                base_url: None,
                authenticated: false,
            },
        }
    }

    pub async fn disconnect(&self) {
        *self.conn.lock().await = None;
    }

    /// Pairs with a Remote Host (`pin` = 6 digits) or, with an empty PIN, connects
    /// to an unauthenticated endpoint such as an SSH-forwarded loopback server.
    pub async fn connect(&self, url: &str, pin: &str) -> Result<RemoteInfo, String> {
        let base_url = normalize_url(url)?;
        let pin = pin.trim();

        let token = if pin.is_empty() {
            None
        } else {
            let resp = self
                .client
                .post(format!("{base_url}/pair"))
                .timeout(Duration::from_secs(8))
                .json(&json!({ "pin": pin }))
                .send()
                .await
                .map_err(|e| format!("cannot reach {base_url}: {e}"))?;
            match resp.status().as_u16() {
                200 => {
                    let v: Value = resp.json().await.map_err(|e| e.to_string())?;
                    Some(
                        v.get("token")
                            .and_then(Value::as_str)
                            .ok_or("pairing response had no token")?
                            .to_string(),
                    )
                }
                403 => return Err("Wrong PIN".to_string()),
                429 => return Err("Too many wrong PINs; the host locked pairing for a minute".to_string()),
                s => return Err(format!("pairing failed (HTTP {s})")),
            }
        };

        let mut health = self
            .client
            .get(format!("{base_url}/health"))
            .timeout(Duration::from_secs(8));
        if let Some(t) = &token {
            health = health.bearer_auth(t);
        }
        let status = health
            .send()
            .await
            .map_err(|e| format!("cannot reach {base_url}: {e}"))?
            .status();
        if !(status.is_success() || status.as_u16() == 503) {
            return Err(format!("remote health check failed (HTTP {status})"));
        }

        (self.log)("remote", &format!("connected to {base_url}"));
        *self.conn.lock().await = Some(Connection { base_url, token });
        Ok(self.info().await)
    }

    async fn connection(&self) -> Result<Connection, String> {
        self.conn
            .lock()
            .await
            .clone()
            .ok_or_else(|| "REMOTE_NOT_CONNECTED: connect to a remote GenieX host first.".to_string())
    }
}

#[async_trait]
impl InferenceBackend for GeniexRemoteAdapter {
    fn badge(&self, _req: &ChatRequest) -> String {
        BADGE.to_string()
    }

    async fn ensure_ready(&self, _req: &ChatRequest) -> Result<(), String> {
        let c = self.connection().await?;
        // Lock-free /health only: never poll /v1/models while generating.
        let mut r = self
            .client
            .get(format!("{}/health", c.base_url))
            .timeout(Duration::from_secs(5));
        if let Some(t) = &c.token {
            r = r.bearer_auth(t);
        }
        let status = r
            .send()
            .await
            .map_err(|e| format!("remote host unreachable: {e}"))?
            .status();
        match status.as_u16() {
            200 | 503 => Ok(()),
            401 => Err("REMOTE_AUTH: the host rejected the token; reconnect with the PIN.".to_string()),
            s => Err(format!("remote health check failed (HTTP {s})")),
        }
    }

    async fn stream_chat(
        &self,
        req: &ChatRequest,
        sink: ChunkSink<'_>,
        cancel: Arc<Notify>,
    ) -> Result<(), String> {
        let c = self.connection().await?;
        stream_chat_completions(
            &self.client,
            &format!("{}/v1/chat/completions", c.base_url),
            c.token.as_deref(),
            geniex_body(&self.last_chat.unlike(req)),
            BADGE,
            sink,
            cancel,
        )
        .await
    }

    async fn shutdown(&self) {
        self.disconnect().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls() {
        assert_eq!(normalize_url("10.0.0.5:18182/").unwrap(), "http://10.0.0.5:18182");
        assert_eq!(normalize_url("https://wos.corp").unwrap(), "https://wos.corp");
        assert!(normalize_url("  ").is_err());
    }
}
