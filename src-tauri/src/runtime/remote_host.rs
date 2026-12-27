//! Remote Host Mode: exposes the local `geniex serve` (which has NO auth of its
//! own and must stay on 127.0.0.1) to other machines behind a 6-digit PIN and
//! per-client Bearer tokens.
//!
//! * `POST /pair {"pin"}` -> `{"token"}` (5 wrong PINs lock pairing for 60 s)
//! * `/health`, `/status`, `/v1/*` require `Authorization: Bearer <token>` and are
//!   streamed through to the upstream; everything else (`/metrics`, docs) is 404.
//!
//! Traffic is plain HTTP: use it on a trusted LAN/VPN, or tunnel it through SSH.

use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderValue, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use rand::Rng;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

const MAX_PIN_FAILURES: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(60);
const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
/// The upstream is on loopback, so a healthy server accepts at once.
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

struct HostState {
    pin: String,
    upstream: String,
    client: reqwest::Client,
    tokens: Mutex<HashSet<String>>,
    failures: Mutex<(u32, Option<Instant>)>,
}

pub struct RemoteHost {
    pub pin: String,
    pub port: u16,
    shutdown: Option<oneshot::Sender<()>>,
}

impl RemoteHost {
    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for RemoteHost {
    fn drop(&mut self) {
        self.stop();
    }
}

fn random_pin() -> String {
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000u32))
}

fn random_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Binds `bind_ip:port` (port 0 = pick one) and proxies to `upstream`
/// (e.g. `http://127.0.0.1:18181`).
pub async fn start(bind_ip: IpAddr, port: u16, upstream: String) -> Result<RemoteHost, String> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::new(bind_ip, port))
        .await
        .map_err(|e| format!("cannot listen on {bind_ip}:{port}: {e}"))?;
    let actual_port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let pin = random_pin();

    let state = Arc::new(HostState {
        pin: pin.clone(),
        upstream: upstream.trim_end_matches('/').to_string(),
        // Only the connect is bounded: replies stream for as long as generation takes. Without
        // this a stopped `geniex serve` can leave the client waiting on PCs where a closed
        // loopback port does not refuse the connection.
        client: reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(UPSTREAM_CONNECT_TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?,
        tokens: Mutex::new(HashSet::new()),
        failures: Mutex::new((0, None)),
    });

    let app = Router::new()
        .route("/pair", post(pair))
        .fallback(proxy)
        .with_state(state);

    let (tx, rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await;
    });

    Ok(RemoteHost {
        pin,
        port: actual_port,
        shutdown: Some(tx),
    })
}

#[derive(Deserialize)]
struct PairRequest {
    pin: String,
}

async fn pair(State(st): State<Arc<HostState>>, Json(req): Json<PairRequest>) -> Response {
    {
        let mut f = st.failures.lock().unwrap();
        if let Some(until) = f.1 {
            if Instant::now() < until {
                return (StatusCode::TOO_MANY_REQUESTS, "pairing locked").into_response();
            }
            *f = (0, None);
        }
    }
    if req.pin.trim() == st.pin {
        let token = random_token();
        st.tokens.lock().unwrap().insert(token.clone());
        st.failures.lock().unwrap().0 = 0;
        return Json(json!({ "token": token })).into_response();
    }
    let mut f = st.failures.lock().unwrap();
    f.0 += 1;
    if f.0 >= MAX_PIN_FAILURES {
        f.1 = Some(Instant::now() + LOCKOUT);
    }
    (StatusCode::FORBIDDEN, "wrong pin").into_response()
}

fn path_allowed(path: &str) -> bool {
    path == "/health" || path == "/status" || path == "/v1" || path.starts_with("/v1/")
}

async fn proxy(State(st): State<Arc<HostState>>, req: Request<Body>) -> Response {
    // Check the path that will really be sent: parsing resolves `..` and `%2e%2e` segments.
    let target = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
    let url = match reqwest::Url::parse(&format!("{}{target}", st.upstream)) {
        Ok(u) if path_allowed(u.path()) => u,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    let authorized = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|t| st.tokens.lock().unwrap().contains(t.trim()))
        .unwrap_or(false);
    if !authorized {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"))],
            "missing or invalid token",
        )
            .into_response();
    }

    let method = req.method().clone();
    if !matches!(method, Method::GET | Method::POST) {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let content_type = req.headers().get(header::CONTENT_TYPE).cloned();
    let body = match axum::body::to_bytes(req.into_body(), MAX_REQUEST_BYTES).await {
        Ok(b) => b,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };

    let mut up = st.client.request(method, url);
    if let Some(ct) = content_type {
        up = up.header(header::CONTENT_TYPE, ct);
    }
    let upstream = match up.body(body).send().await {
        Ok(r) => r,
        Err(e) => {
            return (StatusCode::BAD_GATEWAY, format!("upstream geniex serve unreachable: {e}"))
                .into_response()
        }
    };

    let mut resp = Response::builder().status(upstream.status().as_u16());
    for name in [header::CONTENT_TYPE, header::CACHE_CONTROL] {
        if let Some(v) = upstream.headers().get(&name) {
            resp = resp.header(name, v);
        }
    }
    resp.body(Body::from_stream(upstream.bytes_stream()))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use futures_util::StreamExt;

    async fn mock_upstream() -> String {
        let app = Router::new()
            .route("/health", get(|| async { "ok" }))
            .route("/metrics", get(|| async { "secret-metrics" }))
            .route(
                "/v1/chat/completions",
                post(|body: String| async move {
                    let s = futures_util::stream::iter(vec![
                        Ok::<_, std::convert::Infallible>(axum::body::Bytes::from("data: one\n\n")),
                        Ok(axum::body::Bytes::from(format!("data: echo={}\n\n", body.len()))),
                    ]);
                    Response::builder()
                        .header("content-type", "text/event-stream")
                        .body(Body::from_stream(s))
                        .unwrap()
                }),
            );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn pin_pairing_auth_and_streaming_proxy() {
        let upstream = mock_upstream().await;
        let host = start("127.0.0.1".parse().unwrap(), 0, upstream).await.unwrap();
        let base = format!("http://127.0.0.1:{}", host.port);
        let c = reqwest::Client::builder().no_proxy().build().unwrap();

        // No token -> 401, even for /health.
        assert_eq!(c.get(format!("{base}/health")).send().await.unwrap().status(), 401);

        // Wrong PIN -> 403; correct PIN -> token.
        let wrong = if host.pin == "000000" { "111111" } else { "000000" };
        let r = c.post(format!("{base}/pair")).json(&json!({ "pin": wrong })).send().await.unwrap();
        assert_eq!(r.status(), 403);
        let r = c.post(format!("{base}/pair")).json(&json!({ "pin": host.pin })).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let token = r.json::<serde_json::Value>().await.unwrap()["token"].as_str().unwrap().to_string();
        assert_eq!(token.len(), 48);

        // Authorised health proxied; bogus token rejected.
        let r = c.get(format!("{base}/health")).bearer_auth(&token).send().await.unwrap();
        assert_eq!((r.status().as_u16(), r.text().await.unwrap()), (200, "ok".to_string()));
        assert_eq!(c.get(format!("{base}/health")).bearer_auth("nope").send().await.unwrap().status(), 401);

        // /metrics is never exposed, even with a valid token.
        assert_eq!(c.get(format!("{base}/metrics")).bearer_auth(&token).send().await.unwrap().status(), 404);

        // SSE streaming passes through intact.
        let r = c
            .post(format!("{base}/v1/chat/completions"))
            .bearer_auth(&token)
            .json(&json!({ "stream": true }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(r.headers()["content-type"], "text/event-stream");
        let mut body = String::new();
        let mut s = r.bytes_stream();
        while let Some(b) = s.next().await {
            body.push_str(&String::from_utf8_lossy(&b.unwrap()));
        }
        assert!(body.contains("data: one") && body.contains("echo="), "{body}");
    }

    #[tokio::test]
    async fn dot_segments_cannot_reach_hidden_paths() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let host = start("127.0.0.1".parse().unwrap(), 0, mock_upstream().await).await.unwrap();
        let base = format!("http://127.0.0.1:{}", host.port);
        let c = reqwest::Client::builder().no_proxy().build().unwrap();
        let token = c.post(format!("{base}/pair")).json(&json!({ "pin": host.pin })).send().await.unwrap()
            .json::<serde_json::Value>().await.unwrap()["token"].as_str().unwrap().to_string();

        // A raw socket, because an HTTP client would resolve the dots before sending.
        for path in ["/v1/../metrics", "/v1/%2e%2e/metrics", "/v1/.%2E/metrics", "/v1\\..\\metrics"] {
            let mut s = tokio::net::TcpStream::connect(("127.0.0.1", host.port)).await.unwrap();
            let req = format!("GET {path} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n");
            s.write_all(req.as_bytes()).await.unwrap();
            let mut reply = String::new();
            s.read_to_string(&mut reply).await.unwrap();
            assert!(reply.starts_with("HTTP/1.1 404"), "{path}: {reply}");
        }
    }

    #[tokio::test]
    async fn repeated_wrong_pins_lock_pairing() {
        let host = start("127.0.0.1".parse().unwrap(), 0, "http://127.0.0.1:9".into()).await.unwrap();
        let base = format!("http://127.0.0.1:{}", host.port);
        let c = reqwest::Client::builder().no_proxy().build().unwrap();
        let wrong = if host.pin == "000000" { "111111" } else { "000000" };
        for _ in 0..MAX_PIN_FAILURES {
            let r = c.post(format!("{base}/pair")).json(&json!({ "pin": wrong })).send().await.unwrap();
            assert_eq!(r.status(), 403);
        }
        // Even the right PIN is refused while locked.
        let r = c.post(format!("{base}/pair")).json(&json!({ "pin": host.pin })).send().await.unwrap();
        assert_eq!(r.status(), 429);
    }

    #[tokio::test]
    async fn unreachable_upstream_is_bad_gateway() {
        let host = start("127.0.0.1".parse().unwrap(), 0, "http://127.0.0.1:9".into()).await.unwrap();
        let base = format!("http://127.0.0.1:{}", host.port);
        let c = reqwest::Client::builder().no_proxy().build().unwrap();
        let token = c.post(format!("{base}/pair")).json(&json!({ "pin": host.pin })).send().await.unwrap()
            .json::<serde_json::Value>().await.unwrap()["token"].as_str().unwrap().to_string();
        let r = c.get(format!("{base}/health")).bearer_auth(token).send().await.unwrap();
        assert_eq!(r.status(), 502);
    }
}
