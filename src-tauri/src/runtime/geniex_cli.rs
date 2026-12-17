//! Thin wrappers over the `geniex` CLI for model management on Snapdragon
//! (Windows on Snapdragon). Every call carries `--skip-update` so the CLI never
//! tries to self-update behind the user's back.
//!
//! The CLI is the only writer of its model cache: we never touch that folder
//! directly, we shell out to `geniex pull` / `geniex remove`.

use super::proc::{parse_percent, run_capture, run_streaming};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::Notify;

/// What to pull.
#[derive(Debug, Clone, Default)]
pub struct PullSpec {
    /// `ai-hub-models/Qwen3-4B`, `unsloth/Qwen3-4B-GGUF`, or `local/<name>` for a bundle import.
    pub name: String,
    /// Quantization (`Q4_0`); appended as `name:precision`.
    pub precision: Option<String>,
    /// `aihub|hf|modelscope|docker|localfs`; `localfs` is implied by `local_path`.
    pub hub: Option<String>,
    /// Extracted bundle directory or AI Hub `.zip`.
    pub local_path: Option<PathBuf>,
    /// `llm` or `vlm` (needed when the type cannot be detected).
    pub model_type: Option<String>,
}

fn valid_model_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.len() <= 200
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
}

fn valid_precision(p: &str) -> bool {
    !p.is_empty() && p.len() <= 24 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Builds the argv for `geniex pull`. Rejects anything that could be read as a flag.
pub fn pull_args(spec: &PullSpec) -> Result<Vec<String>, String> {
    if !valid_model_name(&spec.name) {
        return Err(format!("\"{}\" is not a valid model name", spec.name));
    }
    let mut target = spec.name.clone();
    if let Some(p) = &spec.precision {
        if !valid_precision(p) {
            return Err(format!("\"{p}\" is not a valid precision"));
        }
        target = format!("{target}:{p}");
    }
    let mut args = vec!["pull".to_string(), target, "--skip-update".to_string()];
    if let Some(hub) = &spec.hub {
        if !["aihub", "hf", "modelscope", "docker", "localfs"].contains(&hub.as_str()) {
            return Err(format!("unknown model hub \"{hub}\""));
        }
        args.push("--model-hub".into());
        args.push(hub.clone());
    }
    if let Some(path) = &spec.local_path {
        args.push("--local-path".into());
        args.push(path.to_string_lossy().to_string());
    }
    if let Some(t) = &spec.model_type {
        if t != "llm" && t != "vlm" {
            return Err(format!("model type must be llm or vlm, got \"{t}\""));
        }
        args.push("--model-type".into());
        args.push(t.clone());
    }
    Ok(args)
}

/// `name` or `name:precision` (the CLI removes just that precision when one is given).
pub fn remove_args(name: &str) -> Result<Vec<String>, String> {
    let (base, precision) = match name.split_once(':') {
        Some((b, p)) => (b, Some(p)),
        None => (name, None),
    };
    if !valid_model_name(base) || precision.is_some_and(|p| !valid_precision(p)) {
        return Err(format!("\"{name}\" is not a valid model name"));
    }
    Ok(vec!["remove".into(), name.into(), "-y".into(), "--skip-update".into()])
}

/// `local/<slug>` from a folder or zip name: lowercase, `[a-z0-9._-]`, no leading dash.
pub fn local_model_name(path: &Path) -> Result<String, String> {
    let raw = path
        .file_stem()
        .or_else(|| path.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .ok_or("cannot derive a model name from this path")?;
    let slug: String = raw
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_') { c } else { '-' })
        .collect();
    let slug = slug.trim_matches(|c| c == '-' || c == '.').to_string();
    if slug.is_empty() {
        return Err("cannot derive a model name from this path".into());
    }
    Ok(format!("local/{slug}"))
}

/// Checks that `path` looks like something `geniex pull --local-path` accepts:
/// an AI Hub `.zip`, or a directory holding `metadata.json` and `.bin` shards.
pub fn validate_bundle(path: &Path) -> Result<(), String> {
    if path.is_file() {
        let is_zip = path.extension().map(|e| e.eq_ignore_ascii_case("zip")).unwrap_or(false);
        return if is_zip {
            Ok(())
        } else {
            Err("Select an AI Hub .zip or an extracted bundle folder".into())
        };
    }
    if !path.is_dir() {
        return Err(format!("{} does not exist", path.display()));
    }
    if !path.join("metadata.json").is_file() {
        return Err("This folder has no metadata.json; select the extracted bundle folder (metadata.json plus .bin shards)".into());
    }
    let has_bin = std::fs::read_dir(path)
        .map(|rd| {
            rd.flatten()
                .any(|e| e.path().extension().map(|x| x.eq_ignore_ascii_case("bin")).unwrap_or(false))
        })
        .unwrap_or(false);
    if has_bin {
        Ok(())
    } else {
        Err("This folder has metadata.json but no .bin shards".into())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubModel {
    pub name: String,
    pub model_type: String,
    pub chipsets: Vec<String>,
}

/// Parses the box-drawn table printed by `geniex model list` (NAME, TYPE[, CHIPSETS]).
pub fn parse_hub_table(text: &str) -> Vec<HubModel> {
    let mut out = Vec::new();
    for line in text.lines() {
        let cells: Vec<&str> = line.split(['│', '|']).map(str::trim).collect();
        // A data row looks like `│ a │ b │`: empty first/last cell around the borders.
        let inner: Vec<&str> = if cells.len() >= 3 && cells.first() == Some(&"") && cells.last() == Some(&"") {
            cells[1..cells.len() - 1].to_vec()
        } else {
            continue;
        };
        if inner.len() < 2 || inner[0].is_empty() || inner[0].eq_ignore_ascii_case("name") {
            continue;
        }
        out.push(HubModel {
            name: inner[0].to_string(),
            model_type: inner[1].to_string(),
            chipsets: inner
                .get(2)
                .map(|c| c.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
                .unwrap_or_default(),
        });
    }
    out
}

fn geniex_command(exe: &Path, args: &[String]) -> Command {
    let mut cmd = Command::new(exe);
    cmd.args(args);
    cmd
}

/// `geniex pull ...`; `on_line(line, percent)` receives every console line.
pub async fn pull(
    exe: &Path,
    spec: &PullSpec,
    cancel: Arc<Notify>,
    mut on_line: impl FnMut(&str, Option<u8>) + Send,
) -> Result<(), String> {
    let args = pull_args(spec)?;
    let out = run_streaming(geniex_command(exe, &args), cancel, |l| on_line(l, parse_percent(l))).await?;
    if out.code == 0 {
        Ok(())
    } else {
        Err(format!(
            "geniex pull failed (exit {}): {}",
            out.code,
            out.tail.last().cloned().unwrap_or_default()
        ))
    }
}

pub async fn remove(exe: &Path, name: &str) -> Result<(), String> {
    let args = remove_args(name)?;
    let (code, stdout, stderr) = run_capture(geniex_command(exe, &args), Duration::from_secs(120)).await?;
    if code == 0 {
        Ok(())
    } else {
        let msg = if stderr.trim().is_empty() { stdout } else { stderr };
        Err(format!("geniex remove failed (exit {code}): {}", msg.trim()))
    }
}

/// `geniex model list [--all]`: Qualcomm AI Hub models with a QAIRT (NPU) build.
pub async fn hub_list(exe: &Path, all: bool) -> Result<Vec<HubModel>, String> {
    let mut args = vec!["model".to_string(), "list".into(), "--skip-update".into()];
    if all {
        args.push("--all".into());
    }
    let (code, stdout, stderr) = run_capture(geniex_command(exe, &args), Duration::from_secs(60)).await?;
    if code != 0 {
        let msg = if stderr.trim().is_empty() { stdout } else { stderr };
        return Err(format!("geniex model list failed (exit {code}): {}", msg.trim()));
    }
    Ok(parse_hub_table(&stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pull_args_for_hub_gguf_and_bundle() {
        let a = pull_args(&PullSpec {
            name: "unsloth/Qwen3-4B-GGUF".into(),
            precision: Some("Q4_0".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(a, ["pull", "unsloth/Qwen3-4B-GGUF:Q4_0", "--skip-update"]);

        let b = pull_args(&PullSpec {
            name: "local/my-bundle".into(),
            local_path: Some(PathBuf::from(r"C:\models\my bundle.zip")),
            model_type: Some("llm".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            b,
            ["pull", "local/my-bundle", "--skip-update", "--local-path", r"C:\models\my bundle.zip", "--model-type", "llm"]
        );
    }

    #[test]
    fn pull_and_remove_reject_flag_injection() {
        for bad in ["--help", "-y", "a b", "a;b", "a&b", "", "a\nb"] {
            assert!(pull_args(&PullSpec { name: bad.into(), ..Default::default() }).is_err(), "{bad:?}");
            assert!(remove_args(bad).is_err(), "{bad:?}");
        }
        assert!(pull_args(&PullSpec { name: "a/b".into(), precision: Some("Q4_0 --x".into()), ..Default::default() }).is_err());
        assert!(pull_args(&PullSpec { name: "a/b".into(), hub: Some("evil".into()), ..Default::default() }).is_err());
        assert!(pull_args(&PullSpec { name: "a/b".into(), model_type: Some("asr".into()), ..Default::default() }).is_err());
        assert_eq!(remove_args("local/x").unwrap(), ["remove", "local/x", "-y", "--skip-update"]);
        assert_eq!(
            remove_args("unsloth/Qwen3-4B-GGUF:Q4_0").unwrap(),
            ["remove", "unsloth/Qwen3-4B-GGUF:Q4_0", "-y", "--skip-update"]
        );
        assert!(remove_args("a/b:Q4_0 -x").is_err() && remove_args("a/b:").is_err() && remove_args(":Q4_0").is_err());
    }

    #[test]
    fn derives_local_model_names() {
        assert_eq!(local_model_name(Path::new(r"C:\dl\Llama 3.2 3B (W4A16).zip")).unwrap(), "local/llama-3.2-3b--w4a16");
        assert_eq!(local_model_name(Path::new(r"C:\models\qwen3_4b")).unwrap(), "local/qwen3_4b");
        assert!(local_model_name(Path::new(r"C:\---.zip")).is_err());
    }

    #[test]
    fn validates_bundles() {
        let d = std::env::temp_dir().join(format!("geniex-studio-bundle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(validate_bundle(&d).unwrap_err().contains("metadata.json"));
        std::fs::write(d.join("metadata.json"), b"{}").unwrap();
        assert!(validate_bundle(&d).unwrap_err().contains(".bin"));
        std::fs::write(d.join("part_1_of_2.bin"), b"x").unwrap();
        assert!(validate_bundle(&d).is_ok());
        let z = d.join("m.zip");
        std::fs::write(&z, b"PK").unwrap();
        assert!(validate_bundle(&z).is_ok());
        assert!(validate_bundle(&d.join("m.txt")).is_err());
        std::fs::write(d.join("m.txt"), b"x").unwrap();
        assert!(validate_bundle(&d.join("m.txt")).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn parses_hub_tables_with_and_without_chipsets() {
        let plain = "Qualcomm AI Hub models for X Elite (use --all to see every model):\n\n\
┌──────────────────────────┬──────┐\n│ NAME                     │ TYPE │\n├──────────────────────────┼──────┤\n\
│ ai-hub-models/Qwen3-4B   │ llm  │\n│ ai-hub-models/Qwen2.5-VL │ vlm  │\n└──────────────────────────┴──────┘\n";
        let rows = parse_hub_table(plain);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], HubModel { name: "ai-hub-models/Qwen3-4B".into(), model_type: "llm".into(), chipsets: vec![] });
        assert_eq!(rows[1].model_type, "vlm");

        let all = "│ NAME │ TYPE │ CHIPSETS │\n│ m1 │ llm │ x-elite, 8-elite │\n";
        let rows = parse_hub_table(all);
        assert_eq!(rows[0].chipsets, vec!["x-elite", "8-elite"]);
        assert!(parse_hub_table("Error: no chipset").is_empty());
    }

    /// End-to-end through a fake `geniex.cmd`: argv, line streaming, percent parsing, exit codes.
    #[cfg(windows)]
    #[tokio::test]
    async fn pull_and_remove_run_the_cli() {
        let d = std::env::temp_dir().join(format!("geniex-studio-fakecli-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let exe = d.join("geniex.cmd");
        std::fs::write(
            &exe,
            "@echo off\r\necho args: %*\r\nif \"%1\"==\"pull\" (echo downloading 40%%& echo downloading 100%%& echo Download success& exit /b 0)\r\nif \"%1\"==\"remove\" (exit /b 0)\r\necho boom 1>&2\r\nexit /b 7\r\n",
        )
        .unwrap();

        let mut lines: Vec<(String, Option<u8>)> = Vec::new();
        pull(
            &exe,
            &PullSpec { name: "unsloth/Qwen3-4B-GGUF".into(), precision: Some("Q4_0".into()), ..Default::default() },
            Arc::new(Notify::new()),
            |l, p| lines.push((l.to_string(), p)),
        )
        .await
        .unwrap();
        assert!(lines[0].0.contains("pull unsloth/Qwen3-4B-GGUF:Q4_0 --skip-update"), "{lines:?}");
        assert_eq!(lines.iter().filter_map(|l| l.1).collect::<Vec<_>>(), vec![40, 100]);

        remove(&exe, "unsloth/Qwen3-4B-GGUF").await.unwrap();
        let err = hub_list(&exe, true).await.unwrap_err();
        assert!(err.contains("exit 7") && err.contains("boom"), "{err}");
        let _ = std::fs::remove_dir_all(&d);
    }
}
