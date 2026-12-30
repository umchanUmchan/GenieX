//! Lists the documents in a folder without opening any of them.

use crate::docs;
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

/// Folders in folders, at most this deep.
const MAX_DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub path: String,
    pub name: String,
    pub size: i64,
    /// Milliseconds since 1970.
    pub modified: i64,
    /// Only a placeholder is on this PC (OneDrive): opening it would start a download.
    pub cloud_only: bool,
}

#[derive(Debug, Default)]
pub struct Listing {
    pub files: Vec<Found>,
    /// Folders that could not be looked into this time. What was in them is not gone.
    pub closed: Vec<PathBuf>,
}

/// `None` when the folder itself is not there, such as on a drive that is unplugged.
pub fn list(root: &Path) -> Option<Listing> {
    let mut out = Listing::default();
    let entries = std::fs::read_dir(root).ok()?;
    let mut open = vec![(entries, root.to_path_buf(), 0)];
    while let Some((entries, dir, depth)) = open.pop() {
        for entry in entries {
            let Ok(entry) = entry else {
                out.closed.push(dir.clone());
                break;
            };
            let name = entry.file_name().to_string_lossy().to_string();
            // Links can lead in circles. OneDrive folders do not count as links.
            let Ok(kind) = entry.file_type() else { continue };
            // On Windows this does not open the file either.
            let Ok(meta) = entry.metadata() else { continue };
            if kind.is_symlink() || is_hidden(&name, &meta) {
                continue;
            }
            if kind.is_dir() {
                if depth < MAX_DEPTH && !is_for_programs(&name) {
                    match std::fs::read_dir(entry.path()) {
                        Ok(entries) => open.push((entries, entry.path(), depth + 1)),
                        Err(_) => out.closed.push(entry.path()),
                    }
                }
            } else if is_document(&name) {
                let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok());
                out.files.push(Found {
                    path: entry.path().to_string_lossy().to_string(),
                    name,
                    size: meta.len() as i64,
                    modified: modified.map_or(0, |d| d.as_millis() as i64),
                    cloud_only: is_cloud_only(&meta),
                });
            }
        }
    }
    Some(out)
}

fn is_document(name: &str) -> bool {
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    docs::EXTENSIONS.contains(&ext.as_str())
}

/// "~$계약서.docx" is what Word leaves beside a document that is open.
fn is_hidden(name: &str, meta: &Metadata) -> bool {
    name.starts_with('.') || name.starts_with("~$") || attributes(meta) & (HIDDEN | SYSTEM) != 0
}

fn is_for_programs(name: &str) -> bool {
    ["node_modules", "appdata", "$recycle.bin", "windows", "program files", "program files (x86)", "programdata"]
        .contains(&name.to_lowercase().as_str())
}

const HIDDEN: u32 = 0x2;
const SYSTEM: u32 = 0x4;
/// OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS.
const IN_THE_CLOUD: u32 = 0x1000 | 0x4_0000 | 0x40_0000;

fn is_cloud_only(meta: &Metadata) -> bool {
    attributes(meta) & IN_THE_CLOUD != 0
}

#[cfg(windows)]
fn attributes(meta: &Metadata) -> u32 {
    std::os::windows::fs::MetadataExt::file_attributes(meta)
}

#[cfg(not(windows))]
fn attributes(_: &Metadata) -> u32 {
    0
}

/// A folder that holds the user's whole profile or Windows itself: thousands of files that nobody
/// thinks of as their documents.
pub fn is_too_broad(folder: &Path, home: Option<&Path>) -> bool {
    let holds = |inner: &Path| inner.starts_with(folder);
    home.is_some_and(holds) || std::env::var_os("SystemRoot").is_some_and(|w| holds(Path::new(&w)) || folder.starts_with(w))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_documents_and_leaves_out_what_nobody_wrote() {
        let root = std::env::temp_dir().join(format!("geniex-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for file in ["계약.hwpx", "인사/안내서.DOCX", "인사/~$안내서.docx", "사진.jpg", "web/node_modules/a/readme.md", ".git/notes.txt"] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "글").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.join("인사/again")).unwrap();
        let mut found: Vec<String> = list(&root).unwrap().files.into_iter().map(|f| f.name).collect();
        found.sort();
        assert_eq!(found, ["계약.hwpx", "안내서.DOCX"]);
        assert!(list(&root.join("gone")).is_none());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_whole_profile_is_too_much() {
        let home = std::env::temp_dir().join("home").join("me");
        assert!(is_too_broad(&home, Some(&home)) && is_too_broad(home.parent().unwrap(), Some(&home)));
        assert!(!is_too_broad(&home.join("Documents"), Some(&home)));
    }
}
