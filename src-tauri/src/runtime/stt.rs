//! Stage 1 of the hybrid audio router: local speech-to-text with `whisper.cpp`.
//!
//! Used when the active model has no native audio encoder (QAIRT bundles, text-only
//! GGUFs). The recording is transcribed on this machine and the text joins the prompt.
//! Nothing is bundled: the runtime ZIP and the ggml model are fetched on a user click,
//! with the GitHub-published and Hugging Face-published SHA256 checked before use.

use super::{InstallProgress, ProgressSink};
use super::proc::run_capture;
use super::x64_compat::{download_client, extract_zip_around, first_release_with, ReleaseAsset};
use crate::modelstore;
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;

pub const EXE: &str = "whisper-cli.exe";
/// The ggml models live under the original author on Hugging Face. The `ggml-org` name is
/// right for the GitHub releases below, but on Hugging Face it answers 401.
pub const MODEL_REPO: &str = "ggerganov/whisper.cpp";
/// Recent releases, newest first: `/releases/latest` can point at a release without binaries.
const RELEASES_API: &str = "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=20";
const HF_BASE: &str = "https://huggingface.co";

/// Multilingual ggml models offered in the UI, fastest first.
pub const MODEL_CHOICES: &[(&str, &str)] = &[
    ("tiny", "ggml-tiny.bin"),
    ("base", "ggml-base.bin"),
    ("small", "ggml-small.bin"),
];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SttModel {
    pub name: String,
    pub file: String,
    pub path: String,
    pub size_mb: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SttStatus {
    pub runtime_found: bool,
    pub runtime_dir: String,
    pub models_dir: String,
    pub models: Vec<SttModel>,
    pub ready: bool,
}

pub fn exe_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(EXE)
}

/// `ggml-<name>.bin` files of `models_dir`, in the order of `MODEL_CHOICES` first.
pub fn list_models(models_dir: &Path) -> Vec<SttModel> {
    let mut out: Vec<SttModel> = std::fs::read_dir(models_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_string_lossy().to_string();
            let name = file.strip_prefix("ggml-")?.strip_suffix(".bin")?.to_string();
            let meta = e.metadata().ok()?;
            (meta.is_file() && !name.is_empty()).then(|| SttModel {
                name,
                file,
                path: e.path().to_string_lossy().to_string(),
                size_mb: meta.len() / (1024 * 1024),
            })
        })
        .collect();
    let rank = |n: &str| MODEL_CHOICES.iter().position(|(c, _)| *c == n).unwrap_or(usize::MAX);
    out.sort_by(|a, b| rank(&a.name).cmp(&rank(&b.name)).then(a.name.cmp(&b.name)));
    out
}

pub fn status(runtime_dir: &Path, models_dir: &Path) -> SttStatus {
    let runtime_found = exe_path(runtime_dir).is_file();
    let models = list_models(models_dir);
    SttStatus {
        runtime_found,
        runtime_dir: runtime_dir.to_string_lossy().to_string(),
        models_dir: models_dir.to_string_lossy().to_string(),
        ready: runtime_found && !models.is_empty(),
        models,
    }
}

/// The model to use: the preferred one if installed, else `base`, else the first found.
pub fn pick_model<'a>(models: &'a [SttModel], preferred: Option<&str>) -> Option<&'a SttModel> {
    preferred
        .and_then(|p| models.iter().find(|m| m.name == p))
        .or_else(|| models.iter().find(|m| m.name == "base"))
        .or_else(|| models.first())
}

/// `-nt` drops timestamps and `-np` mutes everything but the transcript.
pub fn whisper_args(model: &Path, wav: &Path, language: &str) -> Vec<String> {
    let lang = if language.chars().all(|c| c.is_ascii_alphabetic()) && !language.is_empty() && language.len() <= 8 {
        language
    } else {
        "auto"
    };
    vec![
        "-m".into(),
        model.to_string_lossy().to_string(),
        "-f".into(),
        wav.to_string_lossy().to_string(),
        "-l".into(),
        lang.to_string(),
        "-nt".into(),
        "-np".into(),
    ]
}

/// Joins the transcript lines and drops whisper's non-speech markers.
pub fn parse_transcript(stdout: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for line in stdout.lines() {
        let mut t = line.trim().to_string();
        for marker in ["[BLANK_AUDIO]", "[MUSIC]", "[SILENCE]", "(silence)", "[ Silence ]"] {
            t = t.replace(marker, "");
        }
        let t = t.trim();
        if !t.is_empty() {
            parts.push(t.to_string());
        }
    }
    parts.join(" ")
}

/// Decodes `data:audio/wav;base64,...` and checks the RIFF/WAVE header.
pub fn wav_from_data_url(url: &str) -> Result<Vec<u8>, String> {
    let b64 = url
        .strip_prefix("data:audio/wav;base64,")
        .or_else(|| url.strip_prefix("data:audio/x-wav;base64,"))
        .ok_or("expected a WAV data URL (the app converts recordings to 16 kHz mono WAV)")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("audio data is not valid Base64: {e}"))?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("audio data is not a WAV file".into());
    }
    Ok(bytes)
}

/// Runs whisper.cpp on WAV bytes and returns the transcript.
pub async fn transcribe(exe: &Path, model: &Path, wav: &[u8], language: &str) -> Result<String, String> {
    if !exe.is_file() {
        return Err("whisper.cpp is not installed. Open Runtime Setup and install the speech-to-text runtime.".into());
    }
    if !model.is_file() {
        return Err("No whisper model is installed. Open Runtime Setup and download one.".into());
    }
    let tmp = std::env::temp_dir().join(format!("geniex-studio-stt-{:016x}.wav", rand::random::<u64>()));
    std::fs::write(&tmp, wav).map_err(|e| format!("cannot write temp audio: {e}"))?;
    let mut cmd = tokio::process::Command::new(exe);
    cmd.args(whisper_args(model, &tmp, language));
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    let result = run_capture(cmd, Duration::from_secs(600)).await;
    let _ = std::fs::remove_file(&tmp);
    let (code, stdout, stderr) = result?;
    if code != 0 {
        let tail = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no output");
        return Err(format!("whisper.cpp failed (exit {code}): {tail}"));
    }
    let text = parse_transcript(&stdout);
    if text.is_empty() {
        return Err("No speech was recognised in the recording.".into());
    }
    Ok(text)
}

// ---- downloads --------------------------------------------------------------

/// The Windows CPU build for this architecture (the x64 build also runs under emulation on Arm).
pub fn select_asset(release: &Value, prefer_arm64: bool) -> Result<ReleaseAsset, String> {
    let assets = release["assets"].as_array().ok_or("release JSON has no assets")?;
    let find = |wanted: &str| {
        assets.iter().find(|a| a["name"].as_str().map(|n| n.eq_ignore_ascii_case(wanted)).unwrap_or(false))
    };
    let asset = (prefer_arm64.then(|| find("whisper-bin-arm64.zip")).flatten())
        .or_else(|| find("whisper-bin-x64.zip"))
        .ok_or("No whisper-bin-x64.zip asset in this whisper.cpp release. Download a Windows build manually and use Import ZIP.")?;
    Ok(ReleaseAsset {
        name: asset["name"].as_str().unwrap_or("").to_string(),
        url: asset["browser_download_url"].as_str().ok_or("asset has no download URL")?.to_string(),
        size: asset["size"].as_u64().unwrap_or(0),
        sha256: asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).map(str::to_string),
    })
}

pub fn import_zip(zip: &Path, runtime_dir: &Path) -> Result<usize, String> {
    extract_zip_around(zip, runtime_dir, EXE)
}

pub async fn download_runtime(
    runtime_dir: &Path,
    prefer_arm64: bool,
    progress: ProgressSink<'_>,
    cancel: Arc<Notify>,
) -> Result<String, String> {
    let client = download_client("GenieXStudio-SttInstaller")?;
    progress(InstallProgress { stage: "resolve".into(), downloaded: 0, total: None, message: "Looking for the newest whisper.cpp release with a Windows build".into() });
    let lookup = async {
        client
            .get(RELEASES_API)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("GitHub release lookup failed: {e}"))?
            .json::<Value>()
            .await
            .map_err(|e| format!("GitHub release JSON invalid: {e}"))
    };
    let releases = tokio::select! {
        biased;
        _ = cancel.notified() => return Err("cancelled".to_string()),
        r = lookup => r?,
    };
    let asset = first_release_with(&releases, |r| select_asset(r, prefer_arm64))?;
    let sha = asset.sha256.clone().ok_or(
        "GitHub did not publish a SHA256 digest for this asset, so it cannot be verified. Download the ZIP manually and use Import ZIP.",
    )?;
    let tmp_dir = runtime_dir.join(".download");
    tokio::fs::create_dir_all(&tmp_dir).await.map_err(|e| e.to_string())?;
    let zip_path = tmp_dir.join(&asset.name);
    let file = modelstore::HfFile { path: asset.name.clone(), size: asset.size, sha256: Some(sha) };
    modelstore::download_one(&client, &asset.url, None, &zip_path, &file, 0, asset.size, progress, &cancel).await?;
    progress(InstallProgress { stage: "extract".into(), downloaded: asset.size, total: Some(asset.size), message: "Extracting whisper.cpp".into() });
    let n = import_zip(&zip_path, runtime_dir);
    let _ = std::fs::remove_file(&zip_path);
    let n = n?;
    let msg = format!("Installed whisper.cpp ({n} files) into {}", runtime_dir.display());
    progress(InstallProgress { stage: "done".into(), downloaded: asset.size, total: Some(asset.size), message: msg.clone() });
    Ok(msg)
}

/// `name` is one of `MODEL_CHOICES`; the file lands in `models_dir/ggml-<name>.bin`.
pub async fn download_model(
    base: Option<&str>,
    models_dir: &Path,
    name: &str,
    progress: ProgressSink<'_>,
    cancel: Arc<Notify>,
) -> Result<String, String> {
    let (_, file) = MODEL_CHOICES
        .iter()
        .find(|(n, _)| *n == name)
        .ok_or_else(|| format!("unknown whisper model \"{name}\""))?;
    let dest = models_dir.join(file);
    modelstore::download_hf_file(base.unwrap_or(HF_BASE), MODEL_REPO, file, &dest, progress, cancel).await?;
    Ok(format!("Downloaded {file}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("gx-stt-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn args_never_leak_odd_language_values() {
        let a = whisper_args(Path::new("m.bin"), Path::new("a.wav"), "ko");
        assert_eq!(a, ["-m", "m.bin", "-f", "a.wav", "-l", "ko", "-nt", "-np"]);
        assert_eq!(whisper_args(Path::new("m"), Path::new("a"), "--output-file x")[5], "auto");
        assert_eq!(whisper_args(Path::new("m"), Path::new("a"), "")[5], "auto");
    }

    #[test]
    fn transcript_drops_markers_and_blank_lines() {
        assert_eq!(parse_transcript(" Hello there.\n\n[BLANK_AUDIO]\n  How are you? \n"), "Hello there. How are you?");
        assert_eq!(parse_transcript("[BLANK_AUDIO]\n"), "");
    }

    #[test]
    fn wav_data_urls_are_decoded_and_checked() {
        let mut wav = b"RIFF".to_vec();
        wav.extend([0u8; 4]);
        wav.extend(b"WAVE");
        wav.extend([0u8; 40]);
        let url = format!("data:audio/wav;base64,{}", base64::engine::general_purpose::STANDARD.encode(&wav));
        assert_eq!(wav_from_data_url(&url).unwrap(), wav);
        assert!(wav_from_data_url("data:audio/mpeg;base64,AAAA").is_err());
        assert!(wav_from_data_url("data:audio/wav;base64,@@@").is_err());
        let not_wav = format!("data:audio/wav;base64,{}", base64::engine::general_purpose::STANDARD.encode([1u8; 64]));
        assert!(wav_from_data_url(&not_wav).unwrap_err().contains("not a WAV"));
    }

    #[test]
    fn models_are_listed_in_preference_order() {
        let d = tmp("models");
        for (f, n) in [("ggml-small.bin", 3), ("ggml-base.bin", 2), ("ggml-large-v3.bin", 4), ("notes.txt", 1), ("ggml-.bin", 1)] {
            std::fs::write(d.join(f), vec![0u8; n]).unwrap();
        }
        let names: Vec<String> = list_models(&d).into_iter().map(|m| m.name).collect();
        assert_eq!(names, ["base", "small", "large-v3"]);
        let models = list_models(&d);
        assert_eq!(pick_model(&models, None).unwrap().name, "base");
        assert_eq!(pick_model(&models, Some("small")).unwrap().name, "small");
        assert_eq!(pick_model(&models, Some("tiny")).unwrap().name, "base");
        assert!(pick_model(&[], None).is_none());
        assert!(!status(&d, &d).ready, "no runtime yet");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn release_asset_selection_prefers_the_native_build() {
        let rel = json!({"assets":[
            {"name":"whisper-bin-Win32.zip","browser_download_url":"u0","size":1},
            {"name":"whisper-blas-bin-x64.zip","browser_download_url":"u1","size":1},
            {"name":"whisper-bin-x64.zip","browser_download_url":"u2","size":10,"digest":"sha256:abc"},
        ]});
        let a = select_asset(&rel, false).unwrap();
        assert_eq!((a.name.as_str(), a.url.as_str(), a.sha256.as_deref()), ("whisper-bin-x64.zip", "u2", Some("abc")));
        // No arm64 build published: the x64 one is the fallback on Arm.
        assert_eq!(select_asset(&rel, true).unwrap().name, "whisper-bin-x64.zip");
        let with_arm = json!({"assets":[
            {"name":"whisper-bin-x64.zip","browser_download_url":"u2","size":10},
            {"name":"whisper-bin-arm64.zip","browser_download_url":"u3","size":10},
        ]});
        assert_eq!(select_asset(&with_arm, true).unwrap().name, "whisper-bin-arm64.zip");
        assert!(select_asset(&json!({"assets":[]}), false).is_err());
    }

    #[test]
    fn finds_the_windows_build_in_an_older_release() {
        // whisper.cpp "latest" can be a release without binaries.
        let releases = json!([
            {"tag_name":"v9","assets":[]},
            {"tag_name":"v8","assets":[
                {"name":"whisper-bin-x64.zip","browser_download_url":"x","size":5,"digest":"sha256:abc"}]},
        ]);
        let a = first_release_with(&releases, |r| select_asset(r, false)).unwrap();
        assert_eq!((a.url.as_str(), a.sha256.as_deref()), ("x", Some("abc")));
    }

    #[tokio::test]
    async fn a_cancelled_install_stops_before_the_release_lookup() {
        let cancel = Arc::new(Notify::new());
        cancel.notify_one();
        let d = tmp("cancel");
        assert_eq!(download_runtime(&d, false, &|_| {}, cancel).await.unwrap_err(), "cancelled");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn zip_import_flattens_the_release_folder() {
        let d = tmp("zip");
        let zip_path = d.join("w.zip");
        {
            let mut w = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
            let opt = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            w.start_file("Release/whisper-cli.exe", opt).unwrap();
            w.write_all(b"exe").unwrap();
            w.start_file("Release/whisper.dll", opt).unwrap();
            w.write_all(b"dll").unwrap();
            w.finish().unwrap();
        }
        let dest = d.join("rt");
        assert_eq!(import_zip(&zip_path, &dest).unwrap(), 2);
        assert!(exe_path(&dest).is_file() && dest.join("whisper.dll").is_file());
        std::fs::write(d.join("bad.zip"), b"nope").unwrap();
        assert!(import_zip(&d.join("bad.zip"), &dest).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A fake `whisper-cli.cmd` checks argv and returns a transcript.
    #[cfg(windows)]
    #[tokio::test]
    async fn transcribes_through_the_cli() {
        let d = tmp("run");
        let exe = d.join("whisper-cli.cmd");
        std::fs::write(
            &exe,
            "@echo off\r\nif not \"%1\"==\"-m\" (echo bad args 1>&2& exit /b 2)\r\nif not exist %4 (echo missing wav 1>&2& exit /b 3)\r\necho  [BLANK_AUDIO]\r\necho  Hello from the fake\r\n",
        )
        .unwrap();
        let model = d.join("ggml-base.bin");
        std::fs::write(&model, b"m").unwrap();
        let text = transcribe(&exe, &model, b"RIFF....WAVE", "auto").await.unwrap();
        assert_eq!(text, "Hello from the fake");

        std::fs::write(&exe, "@echo off\r\necho  [BLANK_AUDIO]\r\n").unwrap();
        assert!(transcribe(&exe, &model, b"x", "auto").await.unwrap_err().contains("No speech"));
        std::fs::write(&exe, "@echo off\r\necho boom 1>&2\r\nexit /b 9\r\n").unwrap();
        assert!(transcribe(&exe, &model, b"x", "auto").await.unwrap_err().contains("exit 9"));
        assert!(transcribe(&d.join("missing.exe"), &model, b"x", "auto").await.unwrap_err().contains("not installed"));
        // The temp WAV never outlives the call.
        assert_eq!(
            std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("geniex-studio-stt-")).count(),
            0
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
