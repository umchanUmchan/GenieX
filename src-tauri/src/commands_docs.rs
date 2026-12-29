//! Tauri commands for document attachments. Nothing here touches the network, and the document
//! itself is not copied anywhere: only the passages an answer rests on are kept with the chat.

use crate::docs::{self, worker, DocError, Document};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request};

/// What the screen gets: the document, or a reason it has a text for.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResult {
    document: Option<Document>,
    error: Option<DocError>,
}

async fn read(data: &[u8], password: Option<&str>) -> ReadResult {
    let read = match std::env::current_exe() {
        Ok(exe) => worker::read_in(&exe, data, password).await,
        Err(_) => Err(DocError::Broken),
    };
    match read {
        Ok(document) => ReadResult { document: Some(document), error: None },
        Err(error) => ReadResult { document: None, error: Some(error) },
    }
}

/// A file dropped or pasted into the window: its bytes are the body of the call.
#[tauri::command]
pub async fn document_read_bytes(request: Request<'_>) -> Result<ReadResult, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("expected the bytes of a file".into());
    };
    // Headers take only ASCII, so the screen sends the password as numbers.
    let password = match request.headers().get("x-password").and_then(|v| v.to_str().ok()) {
        Some(list) if !list.is_empty() => {
            let bytes = list.split(',').map(str::parse).collect::<Result<Vec<u8>, _>>().map_err(|e| e.to_string())?;
            Some(String::from_utf8(bytes).map_err(|e| e.to_string())?)
        }
        _ => None,
    };
    Ok(read(data, password.as_deref()).await)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    name: String,
    path: String,
}

#[tauri::command]
pub async fn document_pick(title: String, filter: String) -> Option<Picked> {
    let picked = rfd::AsyncFileDialog::new().set_title(title).add_filter(filter, &docs::EXTENSIONS).pick_file().await?;
    Some(Picked { name: picked.file_name(), path: picked.path().to_string_lossy().to_string() })
}

fn document_path(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if !is_document(&path) || !path.is_file() {
        return Err("The file is not there any more.".into());
    }
    Ok(path)
}

fn is_document(path: &Path) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    path.is_absolute() && docs::EXTENSIONS.contains(&ext.as_str())
}

#[tauri::command]
pub async fn document_read_path(path: String, password: Option<String>) -> Result<ReadResult, String> {
    let path = document_path(&path)?;
    let size = tokio::fs::metadata(&path).await.map_err(|e| e.to_string())?.len();
    if size > docs::MAX_BYTES as u64 {
        return Ok(ReadResult { document: None, error: Some(DocError::TooBig) });
    }
    let data = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    Ok(read(&data, password.as_deref()).await)
}

/// Opens the original in the program Windows uses for it.
#[tauri::command]
pub fn document_open(path: String) -> Result<(), String> {
    let path = document_path(&path)?;
    std::process::Command::new("explorer").arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_documents_can_be_opened() {
        let dir = std::env::temp_dir();
        assert!(is_document(&dir.join("계약서.HWPX")) && is_document(&dir.join("a.pdf")));
        for name in ["a.exe", "a.docx.lnk", "a.docm", "docx", "a."] {
            assert!(!is_document(&dir.join(name)), "{name}");
        }
        assert!(!is_document(Path::new("a.pdf")), "relative paths depend on where the app was started");
        assert!(document_path(&dir.join("not there.pdf").to_string_lossy()).is_err());
    }
}
