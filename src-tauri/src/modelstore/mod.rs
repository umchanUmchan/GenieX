//! Local GGUF model store for the x64 Compat engine: scanning, Hugging Face
//! download (SHA256-verified, cancellable), offline import and removal.
//!
//! Layout (pure ASCII, under `%LOCALAPPDATA%\GenieXStudio\models`):
//!   `<org>__<repo>/<file>.gguf` (+ `mmproj-*.gguf`)   downloaded from Hugging Face
//!   `imported/<file>.gguf`                           imported from disk
//!   `<file>.gguf`                                    dropped in manually

use crate::runtime::{InstallProgress, ProgressSink};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::sync::Notify;

pub const HF_BASE: &str = "https://huggingface.co";
const ID_PREFIX: &str = "local-gguf/";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufModel {
    pub id: String,
    pub file_name: String,
    pub path: String,
    pub size_gb: f64,
    /// Takes pictures: a projector with a vision encoder sits next to it.
    pub vision: bool,
}

fn is_gguf(name: &str) -> bool {
    name.to_lowercase().ends_with(".gguf")
}

fn is_mmproj(name: &str) -> bool {
    name.to_lowercase().contains("mmproj")
}

fn gb(bytes: u64) -> f64 {
    ((bytes as f64) / 1024f64.powi(3) * 10.0).round() / 10.0
}

/// GGUF models in `models_dir` and one level of sub-folders (projectors excluded).
pub fn scan_ggufs(models_dir: &Path) -> Vec<GgufModel> {
    fn visit(dir: &Path, rel: &str, out: &mut Vec<GgufModel>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_file() && is_gguf(&name) && !is_mmproj(&name) {
                let rel_path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
                out.push(GgufModel {
                    id: format!("{ID_PREFIX}{rel_path}"),
                    file_name: name,
                    path: e.path().to_string_lossy().to_string(),
                    size_gb: gb(meta.len()),
                    vision: crate::runtime::caps::caps_for_gguf(&e.path(), false).vision == Some(true),
                });
            }
        }
    }

    let mut out = Vec::new();
    visit(models_dir, "", &mut out);
    if let Ok(rd) = std::fs::read_dir(models_dir) {
        for e in rd.flatten() {
            if e.metadata().map(|m| m.is_dir()).unwrap_or(false) {
                let name = e.file_name().to_string_lossy().to_string();
                visit(&e.path(), &name, &mut out);
            }
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// The file a `local-gguf/<rel>` id names, and nothing else.
fn exact_gguf(models_dir: &Path, model_id: &str) -> Option<PathBuf> {
    let rel = model_id.strip_prefix(ID_PREFIX)?;
    let safe = !rel.is_empty()
        && !rel.contains("..")
        && !rel.starts_with('/')
        && !rel.starts_with('\\')
        && !rel.contains(':');
    safe.then(|| models_dir.join(rel)).filter(|p| p.is_file())
}

/// Maps a model id (`local-gguf/<rel>`), an absolute path or a bare name to a GGUF file.
pub fn resolve_gguf(models_dir: &Path, model_id: &str) -> Result<PathBuf, String> {
    let direct = Path::new(model_id);
    if direct.is_absolute() && direct.is_file() {
        return Ok(direct.to_path_buf());
    }
    if let Some(p) = exact_gguf(models_dir, model_id) {
        return Ok(p);
    }
    let wanted = model_id
        .strip_prefix(ID_PREFIX)
        .unwrap_or_else(|| model_id.rsplit('/').next().unwrap_or(model_id))
        .rsplit('/')
        .next()
        .unwrap_or(model_id)
        .to_lowercase();
    for m in scan_ggufs(models_dir) {
        let file = m.file_name.to_lowercase();
        if file == wanted || file.trim_end_matches(".gguf") == wanted.trim_end_matches(".gguf") {
            return Ok(PathBuf::from(m.path));
        }
    }
    Err(format!(
        "No GGUF file found for \"{model_id}\". Download one from the Model Store or copy a .gguf into {}.",
        models_dir.display()
    ))
}

/// Strict `org/name` validation: the repo becomes a folder name and a URL path.
pub fn validate_repo(repo: &str) -> Result<(), String> {
    let ok = repo.split('/').count() == 2
        && repo.split('/').all(|p| {
            !p.is_empty()
                && p != "."
                && p != ".."
                && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        });
    if ok {
        Ok(())
    } else {
        Err(format!("\"{repo}\" is not a valid Hugging Face repo id (expected org/name)"))
    }
}

pub fn repo_dir(models_dir: &Path, repo: &str) -> PathBuf {
    models_dir.join(repo.replace('/', "__"))
}

/// `Q4_0` matches `model-Q4_0.gguf` but not `IQ4_0`, `Q4_0_4_8` or `Q4_01`.
pub fn quant_matches(file_name: &str, quant: &str) -> bool {
    let name = file_name.to_lowercase();
    let q = quant.to_lowercase();
    if q.is_empty() {
        return false;
    }
    let bytes = name.as_bytes();
    let mut start = 0;
    while let Some(pos) = name[start..].find(&q) {
        let i = start + pos;
        let before_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        let after = i + q.len();
        let after_ok = after >= bytes.len() || !(bytes[after].is_ascii_alphanumeric() || bytes[after] == b'_');
        if before_ok && after_ok {
            return true;
        }
        start = i + 1;
    }
    false
}

/// A downloaded model of `repo` at `quant`, if any.
pub fn find_hf_gguf(models_dir: &Path, repo: &str, quant: &str) -> Option<GgufModel> {
    let dir = repo_dir(models_dir, repo);
    let folder = dir.file_name()?.to_string_lossy().to_string();
    scan_ggufs(models_dir)
        .into_iter()
        .find(|m| m.id.starts_with(&format!("{ID_PREFIX}{folder}/")) && quant_matches(&m.file_name, quant))
}

// ---- Hugging Face ----------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct HfFile {
    pub path: String,
    pub size: u64,
    pub sha256: Option<String>,
}

/// Token lookup order documented by GenieX: GENIEX_HFTOKEN, HF_TOKEN, ~/.cache/huggingface/token.
pub fn hf_token() -> Option<String> {
    for var in ["GENIEX_HFTOKEN", "HF_TOKEN"] {
        if let Ok(v) = std::env::var(var) {
            let v = v.trim().to_string();
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let text = std::fs::read_to_string(PathBuf::from(home).join(".cache").join("huggingface").join("token")).ok()?;
    let t = text.trim().to_string();
    (!t.is_empty()).then_some(t)
}

fn http_error(status: reqwest::StatusCode, what: &str, token_present: bool) -> String {
    match status.as_u16() {
        401 | 403 => format!(
            "Hugging Face denied access to {what} (HTTP {status}). The repo is gated or private, or does not exist. If it is gated, accept its license on huggingface.co and {} (GENIEX_HFTOKEN or HF_TOKEN).",
            if token_present { "make sure your token has Read access" } else { "set an access token" }
        ),
        404 => format!("{what} was not found on Hugging Face (HTTP 404)."),
        _ => format!("Hugging Face returned HTTP {status} for {what}."),
    }
}

pub async fn hf_list_files(
    client: &reqwest::Client,
    base: &str,
    repo: &str,
    token: Option<&str>,
) -> Result<Vec<HfFile>, String> {
    validate_repo(repo)?;
    let mut req = client.get(format!("{base}/api/models/{repo}/tree/main"));
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let resp = req.send().await.map_err(|e| format!("Hugging Face is unreachable: {e}"))?;
    if !resp.status().is_success() {
        return Err(http_error(resp.status(), &format!("repo {repo}"), token.is_some()));
    }
    let v: serde_json::Value = resp.json().await.map_err(|e| format!("invalid Hugging Face response: {e}"))?;
    let mut out = Vec::new();
    for item in v.as_array().cloned().unwrap_or_default() {
        if item["type"] != "file" {
            continue;
        }
        let Some(path) = item["path"].as_str() else { continue };
        out.push(HfFile {
            path: path.to_string(),
            size: item["lfs"]["size"].as_u64().or(item["size"].as_u64()).unwrap_or(0),
            sha256: item["lfs"]["oid"].as_str().map(str::to_string),
        });
    }
    Ok(out)
}

#[derive(Debug)]
pub struct Picked {
    pub model: HfFile,
    pub mmproj: Option<HfFile>,
}

fn is_split(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("-of-") && n.rsplit("-of-").next().map(|t| t.trim_end_matches(".gguf").chars().all(|c| c.is_ascii_digit())).unwrap_or(false)
}

fn mmproj_rank(name: &str) -> u8 {
    let n = name.to_lowercase();
    if n.contains("bf16") {
        1
    } else if n.contains("f16") {
        0
    } else if n.contains("q8_0") {
        2
    } else if n.contains("f32") {
        4
    } else {
        3
    }
}

/// Chooses the model file for `quant` (and a projector for vision/audio models).
pub fn pick_files(files: &[HfFile], quant: &str, want_mmproj: bool) -> Result<Picked, String> {
    // The listing is remote input and these names are joined to the models folder.
    let top: Vec<&HfFile> = files
        .iter()
        .filter(|f| !f.path.contains(['/', '\\', ':']) && !f.path.contains("..") && is_gguf(&f.path))
        .collect();
    let model = top
        .iter()
        .filter(|f| !is_mmproj(&f.path) && !is_split(&f.path) && quant_matches(&f.path, quant))
        .min_by_key(|f| f.path.len())
        .map(|f| (*f).clone());
    let Some(model) = model else {
        let available: Vec<&str> = top.iter().filter(|f| !is_mmproj(&f.path)).map(|f| f.path.as_str()).take(12).collect();
        return Err(format!(
            "No single-file {quant} GGUF in this repo. Available: {}",
            if available.is_empty() { "(none)".to_string() } else { available.join(", ") }
        ));
    };
    let mmproj = if want_mmproj {
        top.iter()
            .filter(|f| is_mmproj(&f.path))
            .min_by_key(|f| (mmproj_rank(&f.path), f.size))
            .map(|f| (*f).clone())
    } else {
        None
    };
    Ok(Picked { model, mmproj })
}

fn encode_path(path: &str) -> String {
    path.split('/')
        .map(|seg| {
            seg.bytes()
                .map(|b| {
                    if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                        (b as char).to_string()
                    } else {
                        format!("%{b:02X}")
                    }
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn download_one(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
    dest: &Path,
    file: &HfFile,
    done_before: u64,
    grand_total: u64,
    progress: ProgressSink<'_>,
    cancel: &Arc<Notify>,
) -> Result<(), String> {
    let part = PathBuf::from(format!("{}.part", dest.display()));
    let mut req = client.get(url);
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let resp = tokio::select! {
        r = req.send() => r.map_err(|e| format!("download failed: {e}"))?,
        _ = cancel.notified() => return Err("cancelled".to_string()),
    };
    if !resp.status().is_success() {
        return Err(http_error(resp.status(), &file.path, token.is_some()));
    }

    let mut out = tokio::fs::File::create(&part).await.map_err(|e| format!("cannot write {}: {e}", part.display()))?;
    let mut hasher = Sha256::new();
    let mut got = 0u64;
    let mut last_emit = 0u64;
    let mut stream = resp.bytes_stream();

    let result: Result<(), String> = async {
        loop {
            let next = tokio::select! {
                n = stream.next() => n,
                _ = cancel.notified() => return Err("cancelled".to_string()),
            };
            let Some(chunk) = next else { break };
            let bytes = chunk.map_err(|e| format!("download interrupted: {e}"))?;
            hasher.update(&bytes);
            out.write_all(&bytes).await.map_err(|e| format!("disk write failed: {e}"))?;
            got += bytes.len() as u64;
            if got - last_emit >= 1024 * 1024 {
                last_emit = got;
                progress(InstallProgress {
                    stage: "download".into(),
                    downloaded: done_before + got,
                    total: Some(grand_total),
                    message: file.path.clone(),
                });
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;
    drop(out);

    let verified = result.and_then(|_| {
        if file.size > 0 && got != file.size {
            return Err(format!("size mismatch for {}: expected {} bytes, got {got}", file.path, file.size));
        }
        if let Some(expected) = &file.sha256 {
            let actual = format!("{:x}", hasher.finalize());
            if !actual.eq_ignore_ascii_case(expected) {
                return Err(format!("SHA256 mismatch for {}: expected {expected}, got {actual}", file.path));
            }
        }
        Ok(())
    });
    match verified {
        Ok(()) => tokio::fs::rename(&part, dest).await.map_err(|e| e.to_string()),
        Err(e) => {
            let _ = tokio::fs::remove_file(&part).await;
            Err(e)
        }
    }
}

/// Downloads `repo`'s `quant` GGUF (plus projector) into `<models>/<org>__<repo>/`.
/// Returns the model id to load.
pub async fn download_hf_gguf(
    base: &str,
    models_dir: &Path,
    repo: &str,
    quant: &str,
    want_mmproj: bool,
    progress: ProgressSink<'_>,
    cancel: Arc<Notify>,
) -> Result<String, String> {
    let client = crate::runtime::x64_compat::download_client("GenieXStudio-ModelStore")?;
    let token = hf_token();

    progress(InstallProgress { stage: "resolve".into(), downloaded: 0, total: None, message: format!("Listing {repo}") });
    let files = hf_list_files(&client, base, repo, token.as_deref()).await?;
    let picked = pick_files(&files, quant, want_mmproj)?;

    // Projector first: a cancelled or failed download must not leave a vision model
    // listed as installed without vision.
    let mut queue = vec![picked.model.clone()];
    if let Some(m) = &picked.mmproj {
        queue.insert(0, m.clone());
    }
    let grand_total: u64 = queue.iter().map(|f| f.size).sum();

    let dir = repo_dir(models_dir, repo);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;

    let mut done = 0u64;
    for file in &queue {
        let dest = dir.join(&file.path);
        let url = format!("{base}/{repo}/resolve/main/{}", encode_path(&file.path));
        download_one(&client, &url, token.as_deref(), &dest, file, done, grand_total, progress, &cancel).await?;
        done += file.size;
    }
    progress(InstallProgress { stage: "done".into(), downloaded: grand_total, total: Some(grand_total), message: picked.model.path.clone() });

    let folder = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    Ok(format!("{ID_PREFIX}{folder}/{}", picked.model.path))
}

/// Downloads one named file of `repo` to `dest` (verified against the listed SHA256 and size).
pub async fn download_hf_file(
    base: &str,
    repo: &str,
    file_name: &str,
    dest: &Path,
    progress: ProgressSink<'_>,
    cancel: Arc<Notify>,
) -> Result<(), String> {
    let client = crate::runtime::x64_compat::download_client("GenieXStudio-ModelStore")?;
    let token = hf_token();
    progress(InstallProgress { stage: "resolve".into(), downloaded: 0, total: None, message: format!("Listing {repo}") });
    let files = hf_list_files(&client, base, repo, token.as_deref()).await?;
    let file = files
        .into_iter()
        .find(|f| f.path == file_name)
        .ok_or_else(|| format!("{file_name} is not in {repo}"))?;
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }
    let url = format!("{base}/{repo}/resolve/main/{}", encode_path(&file.path));
    download_one(&client, &url, token.as_deref(), dest, &file, 0, file.size, progress, &cancel).await?;
    progress(InstallProgress { stage: "done".into(), downloaded: file.size, total: Some(file.size), message: file_name.to_string() });
    Ok(())
}

// ---- import / remove ---------------------------------------------------------

fn has_gguf_magic(path: &Path) -> bool {
    use std::io::Read;
    let mut magic = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut magic)).is_ok() && &magic == b"GGUF"
}

/// Copies a local `.gguf` into `<models>/imported/`. Returns the model id.
pub fn import_gguf(models_dir: &Path, src: &Path) -> Result<String, String> {
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or("the path has no file name")?;
    if !is_gguf(&name) {
        return Err("Only .gguf files can be imported".to_string());
    }
    if !src.is_file() {
        return Err(format!("{} does not exist", src.display()));
    }
    if !has_gguf_magic(src) {
        return Err(format!("{name} is not a valid GGUF file (bad header)"));
    }
    let dir = models_dir.join("imported");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(&name);
    if dest.exists() {
        return Err(format!("{name} is already imported"));
    }
    // Copy beside the target and rename, so an interrupted copy is never listed as a model.
    let part = dir.join(format!("{name}.part"));
    if let Err(e) = std::fs::copy(src, &part).and_then(|_| std::fs::rename(&part, &dest)) {
        let _ = std::fs::remove_file(&part);
        return Err(format!("copy failed: {e}"));
    }
    Ok(format!("{ID_PREFIX}imported/{name}"))
}

/// Deletes a GGUF model and, when nothing else in its folder needs it, the
/// projector and the empty folder. Only paths inside `models_dir` are touched.
pub fn remove_gguf(models_dir: &Path, model_id: &str) -> Result<(), String> {
    // Exact path only: the name fallback of `resolve_gguf` could delete a different model.
    let path = exact_gguf(models_dir, model_id).ok_or_else(|| format!("No GGUF file found for \"{model_id}\"."))?;
    let root = models_dir.canonicalize().map_err(|e| e.to_string())?;
    let canon = path.canonicalize().map_err(|e| e.to_string())?;
    if !canon.starts_with(&root) {
        return Err("refusing to delete a file outside the models folder".to_string());
    }
    std::fs::remove_file(&canon).map_err(|e| format!("cannot delete {}: {e}", canon.display()))?;

    if let Some(dir) = canon.parent().filter(|d| *d != root) {
        let remaining: Vec<_> = std::fs::read_dir(dir).map(|rd| rd.flatten().collect()).unwrap_or_default();
        let has_model = remaining.iter().any(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            is_gguf(&n) && !is_mmproj(&n)
        });
        if !has_model {
            for e in &remaining {
                let n = e.file_name().to_string_lossy().to_string();
                if is_mmproj(&n) {
                    let _ = std::fs::remove_file(e.path());
                }
            }
            let _ = std::fs::remove_dir(dir);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{Body, Bytes};
    use axum::extract::Path as AxPath;
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;
    use std::convert::Infallible;
    use std::sync::Mutex;
    use std::time::Duration;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("geniex-studio-ms-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn hf(path: &str, size: u64) -> HfFile {
        HfFile { path: path.into(), size, sha256: None }
    }

    #[test]
    fn quant_matching_respects_boundaries() {
        assert!(quant_matches("Qwen3-4B-Q4_0.gguf", "Q4_0"));
        assert!(quant_matches("gemma-4-E2B-it-qat-q4_0.gguf", "Q4_0"));
        assert!(!quant_matches("model-IQ4_0.gguf", "Q4_0"));
        assert!(!quant_matches("model-Q4_0_4_8.gguf", "Q4_0"));
        assert!(!quant_matches("model-Q4_01.gguf", "Q4_0"));
        assert!(!quant_matches("model-Q4_K_M.gguf", "Q4_0"));
        assert!(quant_matches("model.Q4_K_M.gguf", "q4_k_m"));
    }

    #[test]
    fn picks_model_and_best_projector() {
        let files = vec![
            hf("README.md", 1),
            hf("m-Q8_0.gguf", 8),
            hf("m-Q4_0.gguf", 4),
            hf("m-UD-Q4_0.gguf", 4),
            hf("mmproj-BF16.gguf", 9),
            hf("mmproj-F16.gguf", 9),
            hf("mmproj-F32.gguf", 20),
            hf("sub/ignored-Q4_0.gguf", 1),
        ];
        let p = pick_files(&files, "Q4_0", true).unwrap();
        assert_eq!(p.model.path, "m-Q4_0.gguf");
        assert_eq!(p.mmproj.unwrap().path, "mmproj-F16.gguf");
        assert!(pick_files(&files, "Q4_0", false).unwrap().mmproj.is_none());

        let err = pick_files(&files, "Q5_K_M", false).unwrap_err();
        assert!(err.contains("m-Q4_0.gguf") && err.contains("Q5_K_M"), "{err}");

        let split = vec![hf("m-Q4_0-00001-of-00003.gguf", 1)];
        assert!(pick_files(&split, "Q4_0", false).is_err());

        for bad in ["..\\m-Q4_0.gguf", "C:m-Q4_0.gguf", "m..-Q4_0.gguf"] {
            assert!(pick_files(&[hf(bad, 1)], "Q4_0", false).is_err(), "{bad}");
        }
    }

    #[test]
    fn remove_never_falls_back_to_a_same_named_model() {
        let dir = tmp("samename");
        std::fs::create_dir_all(dir.join("imported")).unwrap();
        let other = dir.join("imported").join("m.gguf");
        std::fs::write(&other, b"GGUFxxxx").unwrap();
        // Loading may still find it by name; deleting must not.
        assert!(resolve_gguf(&dir, "local-gguf/acme__demo/m.gguf").is_ok());
        assert!(remove_gguf(&dir, "local-gguf/acme__demo/m.gguf").is_err());
        assert!(other.is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_goes_through_a_part_file() {
        let root = tmp("import-part");
        let dir = root.join("models");
        let part = dir.join("imported").join("m.gguf.part");
        std::fs::create_dir_all(dir.join("imported")).unwrap();
        std::fs::write(&part, b"left over from an interrupted copy").unwrap();
        assert!(scan_ggufs(&dir).is_empty());

        std::fs::write(root.join("m.gguf"), b"GGUF1234").unwrap();
        import_gguf(&dir, &root.join("m.gguf")).unwrap();
        assert_eq!(std::fs::read(dir.join("imported").join("m.gguf")).unwrap(), b"GGUF1234");
        assert!(!part.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn failed_projector_download_leaves_no_model_listed() {
        let root = tmp("mmproj-fail");
        let base = mock_hf(b"GGUFmodel".to_vec(), b"GGUFprojector".to_vec(), false, false).await;
        // A directory where the projector's partial file goes makes that download fail.
        std::fs::create_dir_all(root.join("acme__demo-GGUF").join("mmproj-F16.gguf.part")).unwrap();
        let report = |_p: InstallProgress| {};
        let result = download_hf_gguf(&base, &root, "acme/demo-GGUF", "Q4_0", true, &report, Arc::new(Notify::new())).await;
        assert!(result.is_err());
        assert!(scan_ggufs(&root).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn repo_validation_blocks_traversal() {
        assert!(validate_repo("unsloth/Qwen3-4B-GGUF").is_ok());
        for bad in ["../x", "a/../b", "a", "a/b/c", "a/b c", "a\\b", "a/b?x=1", ""] {
            assert!(validate_repo(bad).is_err(), "{bad}");
        }
        assert_eq!(encode_path("a b/ü.gguf"), "a%20b/%C3%BC.gguf");
    }

    #[test]
    fn scan_resolve_import_and_remove() {
        let root = tmp("scan");
        let dir = root.join("models");
        std::fs::create_dir_all(dir.join("unsloth__Qwen3-4B-GGUF")).unwrap();
        std::fs::write(dir.join("top.gguf"), b"GGUFxxxx").unwrap();
        std::fs::write(dir.join("unsloth__Qwen3-4B-GGUF").join("Qwen3-4B-Q4_0.gguf"), b"GGUFxxxx").unwrap();
        std::fs::write(dir.join("unsloth__Qwen3-4B-GGUF").join("mmproj-F16.gguf"), b"GGUFxxxx").unwrap();

        let ids: Vec<String> = scan_ggufs(&dir).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["local-gguf/top.gguf", "local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf"]);
        assert!(resolve_gguf(&dir, "local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf").is_ok());
        assert!(resolve_gguf(&dir, "local-gguf/../outside.gguf").is_err());
        assert!(resolve_gguf(&dir, "unsloth/Qwen3-4B-GGUF:Q4_0").is_err());
        assert!(find_hf_gguf(&dir, "unsloth/Qwen3-4B-GGUF", "Q4_0").is_some());
        assert!(find_hf_gguf(&dir, "unsloth/Qwen3-4B-GGUF", "Q8_0").is_none());

        // Import: header is validated, duplicates are refused.
        std::fs::write(root.join("fake.gguf"), b"not gguf").unwrap();
        assert!(import_gguf(&dir, &root.join("fake.gguf")).unwrap_err().contains("not a valid GGUF"));
        std::fs::write(root.join("good.gguf"), b"GGUF1234").unwrap();
        assert_eq!(import_gguf(&dir, &root.join("good.gguf")).unwrap(), "local-gguf/imported/good.gguf");
        assert!(import_gguf(&dir, &root.join("good.gguf")).unwrap_err().contains("already"));
        assert!(import_gguf(&dir, &root.join("readme.txt")).is_err());

        // Removing the last model also drops its projector and the folder.
        remove_gguf(&dir, "local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf").unwrap();
        assert!(!dir.join("unsloth__Qwen3-4B-GGUF").exists());
        assert!(remove_gguf(&dir, "local-gguf/../../etc").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    fn sha(data: &[u8]) -> String {
        format!("{:x}", Sha256::digest(data))
    }

    async fn mock_hf(model: Vec<u8>, mmproj: Vec<u8>, bad_sha: bool, slow: bool) -> String {
        let model_sha = if bad_sha { "0".repeat(64) } else { sha(&model) };
        let tree = json!([
            {"type":"file","path":"README.md","size":10},
            {"type":"file","path":"demo-Q4_0.gguf","size":model.len(),"lfs":{"oid":model_sha,"size":model.len()}},
            {"type":"file","path":"demo-Q8_0.gguf","size":99,"lfs":{"oid":"x","size":99}},
            {"type":"file","path":"mmproj-F16.gguf","size":mmproj.len(),"lfs":{"oid":sha(&mmproj),"size":mmproj.len()}},
        ]);
        let files = Arc::new(Mutex::new(std::collections::HashMap::from([
            ("demo-Q4_0.gguf".to_string(), model),
            ("mmproj-F16.gguf".to_string(), mmproj),
        ])));
        let app = Router::new()
            .route("/api/models/acme/demo-GGUF/tree/main", get(move || {
                let t = tree.clone();
                async move { Json(t) }
            }))
            .route("/acme/demo-GGUF/resolve/main/:file", get(move |AxPath(file): AxPath<String>| {
                let files = files.clone();
                async move {
                    let data = files.lock().unwrap().get(&file).cloned().unwrap_or_default();
                    let chunks: Vec<Vec<u8>> = data.chunks(64 * 1024).map(|c| c.to_vec()).collect();
                    let s = futures_util::stream::iter(chunks).then(move |c| async move {
                        if slow {
                            tokio::time::sleep(Duration::from_millis(60)).await;
                        }
                        Ok::<Bytes, Infallible>(Bytes::from(c))
                    });
                    axum::response::Response::builder().body(Body::from_stream(s)).unwrap()
                }
            }));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn downloads_a_single_named_file() {
        let root = tmp("single");
        let base = mock_hf(b"GGUFmodel".to_vec(), b"GGUFprojector".to_vec(), false, false).await;
        let dest = root.join("stt").join("projector.bin");
        let sink = |_p: InstallProgress| {};
        download_hf_file(&base, "acme/demo-GGUF", "mmproj-F16.gguf", &dest, &sink, Arc::new(Notify::new()))
            .await
            .unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"GGUFprojector");
        let err = download_hf_file(&base, "acme/demo-GGUF", "missing.bin", &dest, &sink, Arc::new(Notify::new()))
            .await
            .unwrap_err();
        assert!(err.contains("not in"), "{err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn downloads_model_and_projector_with_verified_hashes() {
        let root = tmp("dl");
        let model: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let base = mock_hf(model.clone(), vec![7u8; 100_000], false, false).await;

        let events = Arc::new(Mutex::new(Vec::<InstallProgress>::new()));
        let ev = events.clone();
        let report = move |p: InstallProgress| ev.lock().unwrap().push(p);
        let id = download_hf_gguf(&base, &root, "acme/demo-GGUF", "Q4_0", true, &report, Arc::new(Notify::new()))
            .await
            .unwrap();

        assert_eq!(id, "local-gguf/acme__demo-GGUF/demo-Q4_0.gguf");
        let dir = root.join("acme__demo-GGUF");
        assert_eq!(std::fs::read(dir.join("demo-Q4_0.gguf")).unwrap(), model);
        assert!(dir.join("mmproj-F16.gguf").is_file());
        assert!(!dir.join("demo-Q4_0.gguf.part").exists());
        let ev = events.lock().unwrap();
        assert_eq!(ev.first().unwrap().stage, "resolve");
        assert_eq!(ev.last().unwrap().stage, "done");
        assert_eq!(ev.last().unwrap().total, Some(400_000));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn bad_hash_is_rejected_and_leaves_nothing_behind() {
        let root = tmp("badsha");
        let base = mock_hf(vec![1u8; 50_000], vec![2u8; 10], true, false).await;
        let report = |_p: InstallProgress| {};
        let err = download_hf_gguf(&base, &root, "acme/demo-GGUF", "Q4_0", false, &report, Arc::new(Notify::new()))
            .await
            .unwrap_err();
        assert!(err.contains("SHA256 mismatch"), "{err}");
        let dir = root.join("acme__demo-GGUF");
        assert!(!dir.join("demo-Q4_0.gguf").exists() && !dir.join("demo-Q4_0.gguf.part").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn cancel_stops_the_download_and_removes_the_partial_file() {
        let root = tmp("cancel");
        let base = mock_hf(vec![9u8; 2_000_000], vec![2u8; 10], false, true).await;
        let cancel = Arc::new(Notify::new());
        let c2 = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            c2.notify_one();
        });
        let report = |_p: InstallProgress| {};
        let err = download_hf_gguf(&base, &root, "acme/demo-GGUF", "Q4_0", false, &report, cancel)
            .await
            .unwrap_err();
        assert_eq!(err, "cancelled");
        let dir = root.join("acme__demo-GGUF");
        assert!(!dir.join("demo-Q4_0.gguf").exists() && !dir.join("demo-Q4_0.gguf.part").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
