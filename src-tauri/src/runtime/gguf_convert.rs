//! Turns a fine-tuned chat model (a Hugging Face safetensors folder) into a GGUF.
//!
//! llama.cpp's own converter does the work, started through `bridge/gguf_convert.py`. It needs
//! Python, so the app keeps one of its own in `%LOCALAPPDATA%\GenieXStudio\gguf-tool`: the user
//! installs nothing, and no Python on the PC is used or changed. Where everything comes from, and
//! how to update it, is in `bridge/gguf-converter.md`.

use super::proc::{parse_percent, run_streaming};
use super::x64_compat::{download_client, extract_zip_around};
use super::{InstallProgress, ProgressSink};
use crate::modelstore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;
use tokio::sync::Notify;

const SCRIPT: &str = include_str!("../../bridge/gguf_convert.py");
const CONVERTER: &[u8] = include_bytes!("../../bridge/gguf-converter.zip");
const REQUIREMENTS: &str = include_str!("../../bridge/gguf-requirements.txt");
const MODEL_TYPES: &str = include_str!("../../bridge/gguf-converter-models.txt");

const PYTHON_URL: &str = "https://api.nuget.org/v3-flatcontainer/python/3.12.10/python.3.12.10.nupkg";
const PYTHON_SHA256: &str = "0eb85c2dfccccf1b17352de4c397f69194035b7d37149eacc16f1147d93de3b8";
const PYTHON_SIZE: u64 = 14_515_433;

/// Free space the tool needs while it installs: the downloads and the unpacked files.
const TOOL_BYTES: u64 = 1_200_000_000;

// ---- looking at the model folder --------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceModel {
    /// Suggested name for the result.
    pub name: String,
    pub model_type: Option<String>,
    pub size_bytes: u64,
    /// Rough size of the result for `q4_0` and `q8_0`.
    pub q4_bytes: u64,
    pub q8_bytes: u64,
    pub vision: bool,
    /// Why it cannot be converted; the screen turns it into words.
    pub problem: Option<&'static str>,
    /// What the problem is about: the model type, or the base model of a LoRA.
    pub about: Option<String>,
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// A name that is safe as a file and folder name and for the GenieX command line, which takes only
/// English letters. "내 모델 0.6B" becomes "my-model-0.6B": "0.6B" alone would say too little.
pub fn clean_name(raw: &str) -> String {
    let foreign = raw.trim().chars().next().is_some_and(|c| !c.is_ascii() && c.is_alphabetic());
    let mut out = if foreign { "my-model-".to_string() } else { String::new() };
    for c in raw.trim().chars() {
        let c = if c.is_ascii_alphanumeric() || matches!(c, '.' | '_') { c } else { '-' };
        if c != '-' || !out.ends_with('-') {
            out.push(c);
        }
    }
    let out: String = out.trim_matches(['-', '.', '_']).chars().take(80).collect();
    let out = out.trim_end_matches(['-', '.', '_']).to_string();
    // "mmproj" marks the picture part of a model, and Windows reserves the others.
    let stem = out.split('.').next().unwrap_or_default().to_lowercase();
    let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.ends_with(|c: char| c.is_ascii_digit()));
    if out.is_empty() || reserved || out.to_lowercase().contains("mmproj") {
        "my-model".to_string()
    } else {
        out
    }
}

fn architectures(config: &Value) -> Vec<&str> {
    [&config["text_config"]["architectures"], &config["architectures"]]
        .into_iter()
        .filter_map(|a| a[0].as_str())
        .collect()
}

/// What the folder is called. Hugging Face's cache keeps a model in
/// `models--<owner>--<name>/snapshots/<commit>`, where only `<name>` says which model it is.
fn folder_name(dir: &Path) -> String {
    let name = |p: Option<&Path>| p.and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned());
    let cached = dir
        .parent()
        .filter(|p| name(Some(p)).as_deref() == Some("snapshots"))
        .and_then(|p| name(p.parent()));
    match cached.as_deref().and_then(|repo| repo.strip_prefix("models--")) {
        // Hugging Face allows no "--" inside an owner's or a model's name.
        Some(repo) => repo.rsplit("--").next().unwrap_or_default().to_string(),
        None => name(Some(dir)).unwrap_or_default(),
    }
}

/// Reads only the small files of the folder, so it answers at once and before any download.
pub fn inspect(dir: &Path) -> Result<SourceModel, String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("cannot open {}: {e}", dir.display()))?;
    let (mut safetensors, mut bin, mut gguf) = (0u64, 0u64, false);
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_lowercase();
        // `DirEntry::metadata` does not follow links, and Hugging Face's cache folder is all links.
        let size = std::fs::metadata(e.path()).map(|m| m.len()).unwrap_or(0);
        if name.ends_with(".safetensors") && !name.starts_with("adapter") {
            safetensors += size;
        } else if name.starts_with("pytorch_model") && name.ends_with(".bin") {
            bin += size;
        } else if name.ends_with(".gguf") {
            gguf = true;
        }
    }
    let size_bytes = if safetensors > 0 { safetensors } else { bin };
    let config = read_json(&dir.join("config.json"));
    let adapter = read_json(&dir.join("adapter_config.json"));
    let archs = config.as_ref().map(architectures).unwrap_or_default();

    let (problem, about) = if size_bytes == 0 && adapter.is_some() {
        let base = adapter.as_ref().and_then(|a| a["base_model_name_or_path"].as_str()).map(str::to_string);
        (Some("lora"), base)
    } else if size_bytes == 0 {
        (Some(if gguf { "already-gguf" } else { "no-weights" }), None)
    } else if config.is_none() {
        (Some("no-config"), None)
    } else if !archs.iter().any(|a| MODEL_TYPES.lines().any(|m| m == *a)) {
        (Some("arch"), archs.last().map(|a| a.to_string()))
    } else if config.as_ref().is_some_and(|c| c["quantization_config"]["quant_method"] == "bitsandbytes") {
        (Some("quantized"), None)
    } else if !["tokenizer.json", "tokenizer.model", "vocab.json"].iter().any(|f| dir.join(f).is_file()) {
        (Some("no-tokenizer"), None)
    } else {
        (None, None)
    };

    // Bytes per weight in the source: 4 when it was saved in full precision, otherwise 2.
    let dtype = config.as_ref().and_then(|c| {
        ["dtype", "torch_dtype"]
            .iter()
            .find_map(|k| c[*k].as_str().or_else(|| c["text_config"][*k].as_str()))
    });
    let weights = size_bytes / if dtype == Some("float32") { 4 } else { 2 };
    Ok(SourceModel {
        name: clean_name(&folder_name(dir)),
        model_type: archs.last().map(|a| a.to_string()),
        size_bytes,
        // 4.5 and 8.5 bits per weight; small models are larger because their word table stays at 8 bits.
        q4_bytes: weights * 46 / 80,
        q8_bytes: weights * 86 / 80,
        vision: config.is_some_and(|c| c["vision_config"].is_object()),
        problem,
        about,
    })
}

// ---- the tool ----------------------------------------------------------------

pub struct Tool {
    dir: PathBuf,
}

impl Tool {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn python(&self) -> PathBuf {
        self.dir.join("python").join("python.exe")
    }

    fn converter(&self) -> PathBuf {
        self.dir.join("converter")
    }

    fn marker(&self) -> PathBuf {
        self.dir.join("ready.txt")
    }

    /// Changes whenever this version of the app needs other files than the ones on disk.
    fn version() -> String {
        let mut h = Sha256::new();
        for part in [PYTHON_SHA256.as_bytes(), REQUIREMENTS.as_bytes(), SCRIPT.as_bytes(), CONVERTER] {
            h.update(part);
        }
        format!("{:x}", h.finalize())
    }

    fn packages_version() -> String {
        format!("{PYTHON_SHA256} {:x}", Sha256::digest(REQUIREMENTS.as_bytes()))
    }

    pub fn ready(&self) -> bool {
        self.python().is_file() && std::fs::read_to_string(self.marker()).is_ok_and(|v| v.trim() == Self::version())
    }

    /// Something to delete, also when an installation stopped half-way.
    pub fn on_disk(&self) -> bool {
        self.dir.is_dir()
    }

    pub fn remove(&self) -> Result<(), String> {
        // Without the marker it does not look ready, even if a file cannot be deleted.
        let _ = std::fs::remove_file(self.marker());
        match std::fs::remove_dir_all(&self.dir) {
            Err(e) if self.dir.exists() => Err(format!("cannot delete {}: {e}", self.dir.display())),
            _ => Ok(()),
        }
    }

    /// `-I` keeps the user's own packages and PYTHON settings out.
    fn command(&self) -> Command {
        let mut cmd = Command::new(self.python());
        cmd.args(["-I", "-X", "utf8", "-u"]).current_dir(&self.dir);
        cmd
    }

    pub async fn ensure(&self, progress: ProgressSink<'_>, cancel: Arc<Notify>, log: &(dyn Fn(&str) + Send + Sync)) -> Result<(), String> {
        if self.ready() {
            return Ok(());
        }
        let _ = std::fs::remove_file(self.marker());
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let packages = self.dir.join("packages.txt");
        let wanted = Self::packages_version();
        if !self.python().is_file() || std::fs::read_to_string(&packages).map_or(true, |v| v.trim() != wanted) {
            need_space(&self.dir, TOOL_BYTES)?;
            let _ = std::fs::remove_file(&packages);
            self.install_python(progress, cancel.clone()).await?;
            self.install_packages(progress, cancel.clone(), log).await?;
            std::fs::write(&packages, wanted).map_err(|e| e.to_string())?;
        }
        self.write_converter()?;

        say(progress, "check", None, "Checking the converter");
        let mut cmd = self.command();
        cmd.arg(self.converter().join("gguf_convert.py")).arg("--check");
        run_script(cmd, cancel, progress, log).await?;
        std::fs::write(self.marker(), Self::version()).map_err(|e| e.to_string())
    }

    async fn install_python(&self, progress: ProgressSink<'_>, cancel: Arc<Notify>) -> Result<(), String> {
        let python = self.dir.join("python");
        // From scratch: packages of an older version must not stay behind.
        if python.exists() {
            std::fs::remove_dir_all(&python).map_err(|e| format!("cannot replace {}: {e}", python.display()))?;
        }
        let zip = self.dir.join("python.nupkg");
        let file = modelstore::HfFile { path: "Python 3.12".into(), size: PYTHON_SIZE, sha256: Some(PYTHON_SHA256.into()) };
        let client = download_client("GenieXStudio-GgufTool")?;
        modelstore::download_one(&client, PYTHON_URL, None, &zip, &file, 0, PYTHON_SIZE, progress, &cancel).await?;
        say(progress, "extract", None, "Unpacking Python");
        let from = zip.clone();
        let unpacked = tokio::task::spawn_blocking(move || extract_zip_around(&from, &python, "python.exe")).await;
        let _ = std::fs::remove_file(&zip);
        unpacked.map_err(|e| e.to_string())?.map(|_| ())
    }

    async fn install_packages(&self, progress: ProgressSink<'_>, cancel: Arc<Notify>, log: &(dyn Fn(&str) + Send + Sync)) -> Result<(), String> {
        let list = self.dir.join("requirements.txt");
        std::fs::write(&list, REQUIREMENTS).map_err(|e| e.to_string())?;
        let total = REQUIREMENTS.lines().filter(|l| l.contains("==")).count().max(1);
        let mut cmd = self.command();
        // Ready-made files only, each checked against the SHA256 in the list.
        cmd.args(["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--no-cache-dir"])
            .args(["--no-deps", "--no-warn-script-location", "--only-binary", ":all:", "--require-hashes", "--progress-bar", "off", "-r"])
            .arg(&list);
        let mut seen = 0;
        let out = run_streaming(cmd, cancel, |line| {
            log(line);
            let line = line.trim();
            if line.starts_with("Collecting ") {
                seen += 1;
            }
            // "Collecting" comes before the download; the last step unpacks everything.
            let pct = (seen * 80 / total).min(80) as u8;
            let text = line.split(" (from").next().unwrap_or(line);
            say(progress, "setup", Some(if line.starts_with("Installing") { 85 } else { pct }), text);
        })
        .await?;
        if out.code != 0 {
            return Err(format!("setup: {}", out.tail.join(" | ")));
        }
        Ok(())
    }

    fn write_converter(&self) -> Result<(), String> {
        let dir = self.converter();
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| format!("cannot replace {}: {e}", dir.display()))?;
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        zip::ZipArchive::new(std::io::Cursor::new(CONVERTER))
            .and_then(|mut z| z.extract(&dir))
            .map_err(|e| format!("cannot write the converter: {e}"))?;
        std::fs::write(dir.join("gguf_convert.py"), SCRIPT).map_err(|e| e.to_string())
    }

    /// Writes the GGUF files for `source` into `out_dir`.
    #[allow(clippy::too_many_arguments)]
    pub async fn convert(
        &self,
        source: &Path,
        out_dir: &Path,
        name: &str,
        quant: &str,
        progress: ProgressSink<'_>,
        cancel: Arc<Notify>,
        log: &(dyn Fn(&str) + Send + Sync),
    ) -> Result<Converted, String> {
        say(progress, "convert", None, "Reading the model");
        let mut cmd = self.command();
        cmd.arg(self.converter().join("gguf_convert.py")).arg(source).arg(out_dir).arg(name).arg(quant);
        run_script(cmd, cancel, progress, log).await
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Converted {
    pub files: Vec<String>,
    pub warning: Option<String>,
}

fn say(progress: ProgressSink<'_>, stage: &str, pct: Option<u8>, message: &str) {
    progress(InstallProgress {
        stage: stage.into(),
        downloaded: pct.unwrap_or(0) as u64,
        total: pct.map(|_| 100),
        message: message.into(),
    });
}

/// The result is the last line of JSON; `code: detail` when it says what went wrong.
async fn run_script(cmd: Command, cancel: Arc<Notify>, progress: ProgressSink<'_>, log: &(dyn Fn(&str) + Send + Sync)) -> Result<Converted, String> {
    let mut answer = None;
    let out = run_streaming(cmd, cancel, |line| {
        if line.trim_start().starts_with('{') {
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                answer = Some(v);
                return;
            }
        }
        // The progress bar redraws itself many times a second.
        match parse_percent(line).filter(|_| line.contains("Writing:")) {
            Some(pct) => say(progress, "convert", Some(pct), "Writing the GGUF"),
            None => log(line),
        }
    })
    .await?;
    let answer = answer.ok_or_else(|| format!("failed: {}", out.tail.join(" | ")))?;
    if let Some(code) = answer["error"].as_str() {
        return Err(format!("{code}: {}", answer["detail"].as_str().unwrap_or_default()));
    }
    serde_json::from_value(answer).map_err(|e| format!("failed: {e}"))
}

/// Free bytes on the drive of `path`; `None` when Windows does not say.
fn free_space(path: &Path) -> Option<u64> {
    let path = path.canonicalize().ok()?;
    // Windows answers with `\\?\C:\...`, the drive list has `C:\`.
    let text = path.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    sysinfo::Disks::new_with_refreshed_list()
        .iter()
        .filter(|d| text.to_lowercase().starts_with(&d.mount_point().to_string_lossy().to_lowercase()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(|d| d.available_space())
}

/// `disk: <GB needed>` when `bytes` do not fit on the drive of `path`.
pub fn need_space(path: &Path, bytes: u64) -> Result<(), String> {
    match free_space(path) {
        Some(free) if free < bytes => Err(format!("disk: {:.1}", bytes as f64 / 1e9)),
        _ => Ok(()),
    }
}

/// `name`, with a number behind it when the model list already shows one that would look the same.
pub fn unused_name(models_dir: &Path, name: &str, quant: &str) -> String {
    let listed: Vec<String> = modelstore::scan_ggufs(models_dir).into_iter().map(|m| m.file_name.to_lowercase()).collect();
    free_name(name, |n| listed.contains(&format!("{n}-{quant}.gguf").to_lowercase()))
}

/// Moves the finished files into a folder of their own in `models_dir`. Returns the model id.
pub fn add_to_models(models_dir: &Path, out_dir: &Path, name: &str, files: &[String]) -> Result<String, String> {
    let model = files.first().ok_or("failed: no file was written")?;
    std::fs::create_dir_all(models_dir).map_err(|e| e.to_string())?;
    let folder = free_name(name, |n| models_dir.join(n).exists());
    std::fs::rename(out_dir, models_dir.join(&folder)).map_err(|e| format!("cannot move the result to {}: {e}", models_dir.display()))?;
    Ok(format!("local-gguf/{folder}/{model}"))
}

/// `name`, or `name-2`, `name-3`, ... when `taken` says so.
pub fn free_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    (1..)
        .map(|n| if n == 1 { name.to_string() } else { format!("{name}-{n}") })
        .find(|n| !taken(n))
        .expect("an endless list")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn model_dir(name: &str, files: &[(&str, String)]) -> PathBuf {
        let root = std::env::temp_dir().join(format!("gx-gguf-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let d = root.join("내 모델 v1.0");
        std::fs::create_dir_all(&d).unwrap();
        for (f, text) in files {
            std::fs::write(d.join(f), text).unwrap();
        }
        d
    }

    fn done(d: &Path) {
        let _ = std::fs::remove_dir_all(d.parent().unwrap());
    }

    fn weights() -> (&'static str, String) {
        ("model.safetensors", "x".repeat(8000))
    }

    #[test]
    fn a_complete_model_folder_can_be_converted() {
        let config = json!({"architectures": ["Qwen3ForCausalLM"], "dtype": "float32"}).to_string();
        let d = model_dir("ok", &[("config.json", config), ("tokenizer.json", "{}".into()), weights()]);
        let m = inspect(&d).unwrap();
        assert_eq!((m.problem, m.model_type.as_deref(), m.size_bytes, m.vision), (None, Some("Qwen3ForCausalLM"), 8000, false));
        assert_eq!(m.name, "my-model-v1.0");
        assert_eq!((m.q4_bytes, m.q8_bytes), (1150, 2150));
        done(&d);

        let config = json!({"architectures": ["Qwen3_5ForConditionalGeneration"], "vision_config": {}, "text_config": {"dtype": "bfloat16"}}).to_string();
        let d = model_dir("vision", &[("config.json", config), ("tokenizer.json", "{}".into()), weights()]);
        let m = inspect(&d).unwrap();
        assert_eq!((m.problem, m.vision, m.q4_bytes), (None, true, 2300));
        done(&d);
    }

    #[test]
    fn says_what_is_wrong_before_anything_is_downloaded() {
        let config = |v: Value| ("config.json", v.to_string());
        let qwen = || config(json!({"architectures": ["Qwen3ForCausalLM"]}));
        let tok = || ("tokenizer.json", "{}".to_string());
        let lora = ("adapter_config.json", json!({"base_model_name_or_path": "Qwen/Qwen3-4B"}).to_string());
        let cases = [
            ("lora", vec![lora, ("adapter_model.safetensors", "x".into()), tok()], "lora", Some("Qwen/Qwen3-4B")),
            ("gguf", vec![("m.gguf", "GGUF".into())], "already-gguf", None),
            ("empty", vec![qwen()], "no-weights", None),
            ("noconf", vec![weights()], "no-config", None),
            ("arch", vec![config(json!({"architectures": ["MyOwnNet"]})), weights(), tok()], "arch", Some("MyOwnNet")),
            (
                "bnb",
                vec![config(json!({"architectures": ["Qwen3ForCausalLM"], "quantization_config": {"quant_method": "bitsandbytes"}})), weights(), tok()],
                "quantized",
                None,
            ),
            ("notok", vec![qwen(), weights()], "no-tokenizer", None),
        ];
        for (name, files, problem, about) in cases {
            let d = model_dir(name, &files);
            let m = inspect(&d).unwrap();
            assert_eq!((m.problem, m.about.as_deref()), (Some(problem), about), "{name}");
            done(&d);
        }
        assert!(inspect(Path::new("no/such/folder")).is_err());
    }

    #[test]
    fn names_are_safe_for_files_and_command_lines() {
        for (raw, clean) in [
            ("Qwen3-0.6B My Tune", "Qwen3-0.6B-My-Tune"),
            ("  ../evil  ", "evil"),
            ("한글 모델", "my-model"),
            ("내 모델 0.6B", "my-model-0.6B"),
            ("Qwen3 한국어 tune", "Qwen3-tune"),
            ("--flag", "flag"),
            ("nul", "my-model"),
            ("COM1.x", "my-model"),
            ("mmproj-test", "my-model"),
            ("", "my-model"),
        ] {
            assert_eq!(clean_name(raw), clean, "{raw}");
        }
        assert_eq!(clean_name(&"a".repeat(300)).len(), 80);
    }

    #[test]
    fn a_model_in_hugging_faces_cache_gets_its_own_name() {
        let commit = "c1899de289a04d12100db370d81485cdf75e47ca";
        for (path, name) in [
            (vec!["models--Qwen--Qwen3-0.6B", "snapshots", commit], "Qwen3-0.6B"),
            (vec!["models--gpt2", "snapshots", commit], "gpt2"),
            // Only that layout: other folders keep their own name.
            (vec!["my-tune", "snapshots", "step-500"], "step-500"),
            (vec!["models--Qwen--Qwen3-0.6B", "merged"], "merged"),
        ] {
            let dir: PathBuf = path.iter().collect();
            assert_eq!(folder_name(&dir), name, "{}", dir.display());
        }
    }

    #[test]
    fn a_result_never_replaces_another_model() {
        let root = model_dir("move", &[]);
        let models = root.join("models");
        let mut ids = Vec::new();
        for quant in ["q4_0", "q4_0", "q8_0"] {
            let out = root.join("out");
            std::fs::create_dir_all(&out).unwrap();
            let name = unused_name(&models, "m", quant);
            let file = format!("{name}-{}.gguf", quant.to_uppercase());
            std::fs::write(out.join(&file), "GGUF").unwrap();
            ids.push(add_to_models(&models, &out, &name, &[file]).unwrap());
        }
        // The list shows the file names, so those differ too.
        assert_eq!(ids, ["local-gguf/m/m-Q4_0.gguf", "local-gguf/m-2/m-2-Q4_0.gguf", "local-gguf/m-3/m-Q8_0.gguf"]);
        assert!(ids.iter().all(|id| modelstore::resolve_gguf(&models, id).is_ok()));
        done(&root);
    }

    #[test]
    fn the_picture_part_is_found_beside_the_model() {
        const PART: &str = "mmproj.gguf";
        assert!(SCRIPT.contains(&format!("out_dir / \"{PART}\"")), "the script writes another name");
        let d = model_dir("part", &[("m-Q4_0.gguf", "GGUF".into()), (PART, "GGUF".into())]);
        assert_eq!(super::super::x64_compat::mmproj_for_model(&d.join("m-Q4_0.gguf")), Some(d.join(PART)));
        done(&d);
    }

    #[test]
    fn the_carried_converter_is_complete() {
        let z = zip::ZipArchive::new(std::io::Cursor::new(CONVERTER)).unwrap();
        for f in ["LICENSE", "conversion/__init__.py", "conversion/qwen.py", "gguf-py/gguf/quants.py"] {
            assert!(z.file_names().any(|n| n == f), "{f}");
        }
        for m in ["Qwen3ForCausalLM", "LlamaForCausalLM", "Gemma3ForCausalLM"] {
            assert!(MODEL_TYPES.lines().any(|l| l == m), "{m}");
        }
        // pip refuses the whole list when one entry has no hash.
        let packages = REQUIREMENTS.lines().filter(|l| l.contains("==")).count();
        assert!(packages > 30 && REQUIREMENTS.matches("--hash=sha256:").count() >= packages);
    }

    #[test]
    fn a_tool_of_another_version_is_not_ready() {
        let d = model_dir("ready", &[]);
        let tool = Tool::new(d.join("gguf-tool"));
        assert!(!tool.on_disk() && !tool.ready());
        std::fs::create_dir_all(d.join("gguf-tool/python")).unwrap();
        std::fs::write(tool.python(), "").unwrap();
        std::fs::write(tool.marker(), "older").unwrap();
        assert!(tool.on_disk() && !tool.ready());
        std::fs::write(tool.marker(), Tool::version()).unwrap();
        assert!(tool.ready());
        tool.remove().unwrap();
        assert!(!tool.on_disk() && tool.remove().is_ok());
        done(&d);
    }

    #[tokio::test]
    async fn reads_the_result_and_the_reason_from_the_last_json_line() {
        let run = |text: &'static str| async move {
            // `args` would escape the quotes of the JSON, and cmd prints the escapes too.
            #[cfg(windows)]
            let cmd = {
                let mut cmd = Command::new("cmd");
                cmd.raw_arg("/C").raw_arg(text);
                cmd
            };
            #[cfg(not(windows))]
            let cmd = {
                let mut cmd = Command::new("sh");
                cmd.args(["-c", text]);
                cmd
            };
            run_script(cmd, Arc::new(Notify::new()), &|_| {}, &|_| {}).await
        };
        let quote = |json: &str| -> &'static str {
            let line = if cfg!(windows) { format!("echo Writing: 50%& echo {json}") } else { format!("echo Writing: 50%; echo '{json}'") };
            Box::leak(line.into_boxed_str())
        };
        let ok = run(quote(r#"{"files": ["a.gguf"], "warning": null}"#)).await.unwrap();
        assert_eq!(ok, Converted { files: vec!["a.gguf".into()], warning: None });
        assert_eq!(run(quote(r#"{"error": "own-code", "detail": "x"}"#)).await.unwrap_err(), "own-code: x");
        assert!(run("echo nothing").await.unwrap_err().starts_with("failed: nothing"));
    }

    /// The whole way with the real downloads (about 180 MB) and a real model:
    /// `GENIEX_GGUF_SOURCE=<model folder> GENIEX_GGUF_WORK=<empty folder> cargo test real_conversion -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "downloads about 180 MB and needs a model folder"]
    async fn real_conversion() {
        let source = PathBuf::from(std::env::var("GENIEX_GGUF_SOURCE").expect("GENIEX_GGUF_SOURCE"));
        let work = PathBuf::from(std::env::var("GENIEX_GGUF_WORK").expect("GENIEX_GGUF_WORK"));
        let model = inspect(&source).unwrap();
        assert_eq!(model.problem, None);
        let tool = Tool::new(work.join("gguf-tool"));
        let show = |p: InstallProgress| eprintln!("{} {}/{:?} {}", p.stage, p.downloaded, p.total, p.message);
        let (cancel, log) = (Arc::new(Notify::new()), |l: &str| eprintln!("  {l}"));
        let started = std::time::Instant::now();
        tool.ensure(&show, cancel.clone(), &log).await.unwrap();
        eprintln!("ready after {:?}", started.elapsed());
        assert!(tool.ready());
        let out = work.join("out");
        std::fs::create_dir_all(&out).unwrap();
        let done = tool.convert(&source, &out, &model.name, "q4_0", &show, cancel, &log).await.unwrap();
        eprintln!("converted after {:?}: {done:?}", started.elapsed());
        let size = std::fs::metadata(out.join(&done.files[0])).unwrap().len();
        eprintln!("expected {} bytes, got {size}", model.q4_bytes);
        let id = add_to_models(&work.join("models"), &out, &model.name, &done.files).unwrap();
        assert!(modelstore::resolve_gguf(&work.join("models"), &id).is_ok());
    }
}
