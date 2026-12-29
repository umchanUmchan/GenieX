//! Child-process helpers shared by the x64 Compat and GenieX Local adapters.

use super::backend::LogSink;
use super::job;
use std::collections::VecDeque;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, Notify};

/// HTTP client for loopback servers. Bypasses system/corporate proxies, which
/// would otherwise try to route `127.0.0.1` through the proxy.
pub fn local_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("reqwest client")
}

/// Asks the OS for a currently free loopback port.
pub fn free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("cannot allocate a free port: {e}"))?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| e.to_string())
}

fn pump_lines<R: AsyncRead + Unpin + Send + 'static>(
    reader: R,
    source: &'static str,
    log: LogSink,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        // Bytes, not `lines()`: one non-UTF-8 byte would end forwarding and close the pipe.
        let mut reader = BufReader::new(reader);
        let mut buf = Vec::new();
        while matches!(reader.read_until(b'\n', &mut buf).await, Ok(n) if n > 0) {
            let line = String::from_utf8_lossy(&buf);
            let line = line.trim_end();
            if !line.is_empty() {
                log(source, line);
            }
            buf.clear();
        }
    })
}

/// Spawns a hidden child process, binds it to the kill-on-close Job Object and
/// forwards its stdout/stderr to the console drawer.
pub fn spawn_managed(mut cmd: Command, source: &'static str, log: LogSink) -> Result<Child, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to start {source}: {e}"))?;

    if let Some(pid) = child.id() {
        match job::assign_to_global_job(pid) {
            Ok(()) => log(source, &format!("pid {pid} attached to kill-on-close Job Object")),
            Err(e) => log(source, &format!("warning: Job Object attach failed: {e}")),
        }
    }
    if let Some(out) = child.stdout.take() {
        pump_lines(out, source, log.clone());
    }
    if let Some(err) = child.stderr.take() {
        pump_lines(err, source, log);
    }
    Ok(child)
}

/// Waits until `url` answers with a success status (or 503 when `loading_ok`,
/// which `geniex serve` returns while a model is loading but the server is up).
pub async fn wait_http_ready(
    client: &reqwest::Client,
    url: &str,
    child: &mut Child,
    timeout: Duration,
    loading_ok: bool,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("process exited early ({status})"));
        }
        if let Ok(resp) = client
            .get(url)
            .timeout(Duration::from_secs(3))
            .send()
            .await
        {
            let code = resp.status();
            if code.is_success() || (loading_ok && code.as_u16() == 503) {
                return Ok(());
            }
        }
        if Instant::now() >= deadline {
            return Err(format!("timed out waiting for {url}"));
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// Terminates a child and waits briefly so file handles (model, DLLs) are released.
pub async fn stop_child(child: &mut Child) {
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
}

/// Removes ANSI escape sequences (colours, cursor moves) from a console line.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// Last `NN%` value found in a progress line.
pub fn parse_percent(line: &str) -> Option<u8> {
    let bytes = line.as_bytes();
    let mut best = None;
    for (i, b) in bytes.iter().enumerate() {
        if *b == b'%' {
            let digits: String = line[..i]
                .chars()
                .rev()
                .take_while(|c| c.is_ascii_digit())
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            if let Ok(n) = digits.parse::<u16>() {
                if n <= 100 {
                    best = Some(n as u8);
                }
            }
        }
    }
    best
}

fn pump_chunks<R: AsyncRead + Unpin + Send + 'static>(mut reader: R, tx: mpsc::UnboundedSender<String>) {
    tokio::spawn(async move {
        let mut pending: Vec<u8> = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = match reader.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            for &b in &buf[..n] {
                // Progress bars redraw with a bare '\r', so both \r and \n end a line.
                if b == b'\n' || b == b'\r' {
                    if !pending.is_empty() {
                        let line = strip_ansi(&String::from_utf8_lossy(&pending));
                        let line = line.trim();
                        if !line.is_empty() && tx.send(line.to_string()).is_err() {
                            return;
                        }
                        pending.clear();
                    }
                } else {
                    pending.push(b);
                }
            }
        }
        if !pending.is_empty() {
            let line = strip_ansi(&String::from_utf8_lossy(&pending));
            let _ = tx.send(line.trim().to_string());
        }
    });
}

#[derive(Debug)]
pub struct CliOutput {
    pub code: i32,
    /// Last few output lines, for error messages.
    pub tail: Vec<String>,
}

pub fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Runs a CLI to completion, feeding every output line (stdout+stderr) to `on_line`.
/// `cancel` kills the process and yields `Err("cancelled")`.
pub async fn run_streaming(
    mut cmd: Command,
    cancel: Arc<Notify>,
    mut on_line: impl FnMut(&str) + Send,
) -> Result<CliOutput, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_window(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| format!("failed to start process: {e}"))?;
    if let Some(pid) = child.id() {
        let _ = job::assign_to_global_job(pid);
    }
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    if let Some(out) = child.stdout.take() {
        pump_chunks(out, tx.clone());
    }
    if let Some(err) = child.stderr.take() {
        pump_chunks(err, tx.clone());
    }
    drop(tx);

    let mut tail: VecDeque<String> = VecDeque::new();
    loop {
        tokio::select! {
            line = rx.recv() => match line {
                Some(l) => {
                    on_line(&l);
                    if tail.len() >= 8 { tail.pop_front(); }
                    tail.push_back(l);
                }
                None => break,
            },
            _ = cancel.notified() => {
                stop_child(&mut child).await;
                return Err("cancelled".to_string());
            }
        }
    }
    let status = tokio::time::timeout(Duration::from_secs(10), child.wait())
        .await
        .map_err(|_| "process did not exit".to_string())?
        .map_err(|e| e.to_string())?;
    Ok(CliOutput {
        code: status.code().unwrap_or(-1),
        tail: tail.into_iter().collect(),
    })
}

/// Runs a short CLI and captures stdout/stderr, killing it after `timeout`.
pub async fn run_capture(mut cmd: Command, timeout: Duration) -> Result<(i32, String, String), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_window(&mut cmd);
    let child = cmd.spawn().map_err(|e| format!("failed to start process: {e}"))?;
    if let Some(pid) = child.id() {
        let _ = job::assign_to_global_job(pid);
    }
    let out = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| format!("process timed out after {}s", timeout.as_secs()))?
        .map_err(|e| e.to_string())?;
    Ok((
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_ansi_and_parses_percent() {
        assert_eq!(strip_ansi("\u{1b}[32mdownloading\u{1b}[0m 45%"), "downloading 45%");
        assert_eq!(parse_percent("[=====>   ] 45% 1.2 GiB/2.6 GiB"), Some(45));
        assert_eq!(parse_percent("12% then 87%"), Some(87));
        assert_eq!(parse_percent("no progress"), None);
        assert_eq!(parse_percent("999%"), None);
    }

    #[tokio::test]
    async fn log_forwarding_survives_non_utf8_bytes() {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = seen.clone();
        let log: LogSink = Arc::new(move |_, line| sink.lock().unwrap().push(line.to_string()));
        pump_lines(&b"a\r\nbad \xff byte\nlast"[..], "test", log).await.unwrap();
        assert_eq!(*seen.lock().unwrap(), ["a", "bad \u{fffd} byte", "last"]);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn streams_lines_split_on_cr_and_lf_and_reports_exit_code() {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "echo first&& echo second&& exit 3"]);
        let mut lines = Vec::new();
        let out = run_streaming(cmd, Arc::new(Notify::new()), |l| lines.push(l.to_string()))
            .await
            .unwrap();
        assert_eq!(lines, vec!["first", "second"]);
        assert_eq!(out.code, 3);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn cancel_kills_the_process() {
        let mut cmd = Command::new("ping");
        cmd.args(["-n", "30", "127.0.0.1"]);
        let cancel = Arc::new(Notify::new());
        let c2 = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            c2.notify_one();
        });
        let err = run_streaming(cmd, cancel, |_| {}).await.unwrap_err();
        assert_eq!(err, "cancelled");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn capture_returns_stdout_and_times_out() {
        let mut ok = Command::new("cmd");
        ok.args(["/C", "echo hello"]);
        let (code, out, _) = run_capture(ok, Duration::from_secs(10)).await.unwrap();
        assert_eq!((code, out.trim()), (0, "hello"));

        let mut slow = Command::new("ping");
        slow.args(["-n", "30", "127.0.0.1"]);
        assert!(run_capture(slow, Duration::from_millis(300)).await.unwrap_err().contains("timed out"));
    }
}
