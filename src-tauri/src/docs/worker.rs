//! Reads a document in a second copy of this program, so that a file that crashes the reader, or
//! never ends, takes only that copy with it.

use super::{read, DocError, Document};
use crate::runtime::{job, proc};
use std::io::{Read, Write};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

const ARG: &str = "--read-document";
const TIMEOUT: Duration = Duration::from_secs(90);

/// The work of the second copy. `false` when this is the app itself.
pub fn run_if_asked() -> bool {
    if std::env::args_os().nth(1).is_none_or(|a| a != ARG) {
        return false;
    }
    // Deeply nested files need more than the 1 MB a Windows main thread has.
    let reader = std::thread::Builder::new().stack_size(64 * 1024 * 1024).spawn(|| {
        let mut input = Vec::new();
        std::io::stdin().lock().read_to_end(&mut input).ok()?;
        let (length, rest) = input.split_first_chunk::<4>()?;
        let (password, data) = rest.split_at_checked(u32::from_le_bytes(*length) as usize)?;
        let password = std::str::from_utf8(password).ok().filter(|p| !p.is_empty());
        serde_json::to_vec(&read(data, password)).ok()
    });
    let output = reader.ok().and_then(|t| t.join().ok().flatten());
    if let Some(json) = output {
        let _ = std::io::stdout().lock().write_all(&json);
    }
    true
}

/// `exe` is this program. The password goes through the pipe: command lines are visible to others.
pub async fn read_in(exe: &Path, data: &[u8], password: Option<&str>) -> Result<Document, DocError> {
    if data.len() > super::MAX_BYTES {
        return Err(DocError::TooBig);
    }
    let mut cmd = Command::new(exe);
    cmd.arg(ARG).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    proc::hide_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|_| DocError::Broken)?;
    if let Some(pid) = child.id() {
        let _ = job::assign_to_global_job(pid);
    }
    let mut stdin = child.stdin.take().ok_or(DocError::Broken)?;
    let password = password.unwrap_or_default().as_bytes();
    let work = async {
        // A copy that died early closes the pipe; its missing answer says enough.
        let _ = async {
            stdin.write_all(&(password.len() as u32).to_le_bytes()).await?;
            stdin.write_all(password).await?;
            stdin.write_all(data).await?;
            stdin.shutdown().await
        }
        .await;
        drop(stdin);
        child.wait_with_output().await
    };
    let out = tokio::time::timeout(TIMEOUT, work).await.map_err(|_| DocError::TooSlow)?;
    let out = out.map_err(|_| DocError::Broken)?;
    serde_json::from_slice::<Result<Document, DocError>>(&out.stdout).map_err(|_| DocError::Broken)?
}
