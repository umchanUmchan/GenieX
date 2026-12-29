//! Tauri commands for document attachments. Nothing here touches the network, and the document
//! itself is not copied anywhere: only the passages an answer rests on are kept with the chat.

use crate::docs::{self, word, worker, DocError, Document};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, WebviewWindow};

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
pub async fn document_pick(window: WebviewWindow, title: String, filter: String) -> Option<Picked> {
    // With the window as its parent the dialog stays in front of it, and there is only one.
    let dialog = rfd::AsyncFileDialog::new().set_parent(&window).set_title(title).add_filter(filter, &docs::EXTENSIONS);
    let picked = dialog.pick_file().await?;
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
    // A name typed into the picker can be any file.
    if !is_document(Path::new(&path)) {
        return Ok(ReadResult { document: None, error: Some(DocError::Unsupported) });
    }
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

/// Writes a reply to a Word file where the user picks; null when the dialog was closed.
#[tauri::command]
pub async fn document_save_word(
    app: AppHandle,
    window: WebviewWindow,
    name: String,
    blocks: Vec<word::Block>,
    note: Option<String>,
) -> Result<Option<String>, String> {
    let file = word::write(&blocks, note.as_deref())?;
    let mut dialog = rfd::AsyncFileDialog::new().set_parent(&window).set_file_name(name).add_filter("Word", &["docx"]);
    // Without a start folder the installed app opens the dialog in its own program folder.
    if let Some(dir) = app.path().document_dir().ok().filter(|d| d.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let Some(picked) = dialog.save_file().await else { return Ok(None) };
    let mut path = picked.path().to_path_buf();
    // An added extension could name a file that is there already, about which nobody was asked.
    if path.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() != Some("docx") {
        path.as_mut_os_string().push(".docx");
        if path.exists() {
            return Err(format!("{} is already there", path.display()));
        }
    }
    tokio::fs::write(&path, file).await.map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn another_kind_of_file_is_not_called_missing() {
        let read = document_read_path("C:\\표.xlsx".into(), None).await.unwrap();
        assert_eq!(read.error, Some(DocError::Unsupported));
    }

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
