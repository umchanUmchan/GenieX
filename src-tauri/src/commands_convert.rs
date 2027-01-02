//! Tauri commands that turn a fine-tuned model into a GGUF (`runtime::gguf_convert`).

use crate::commands_store::progress_sink;
use crate::runtime::geniex_cli::{self, PullSpec};
use crate::runtime::geniex_local::GeniexLocalAdapter;
use crate::runtime::gguf_convert::{self, SourceModel, Tool};
use crate::runtime::InstallProgress;
use crate::AppState;
use serde::Serialize;
use std::path::PathBuf;
use tauri::ipc::Channel;
use tauri::State;

fn tool_dir() -> PathBuf {
    crate::hardware::default_data_dir().join("gguf-tool")
}

fn folder(path: &str) -> PathBuf {
    PathBuf::from(path.trim().trim_matches('"'))
}

/// `local/<name>`. The suffix is for `local_model_name`, which takes one off.
fn geniex_id(name: &str) -> Result<String, String> {
    geniex_cli::local_model_name(&PathBuf::from(format!("{name}.gguf")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufToolStatus {
    pub ready: bool,
    pub on_disk: bool,
}

#[tauri::command]
pub async fn gguf_tool_status() -> GgufToolStatus {
    let tool = Tool::new(tool_dir());
    GgufToolStatus { ready: tool.ready(), on_disk: tool.on_disk() }
}

/// Deletes the app's own Python and the converter. Models stay.
#[tauri::command]
pub async fn gguf_tool_remove(state: State<'_, AppState>) -> Result<(), String> {
    let _guard = state.transfer.begin()?;
    tokio::task::spawn_blocking(|| Tool::new(tool_dir()).remove()).await.map_err(|e| e.to_string())??;
    (state.log)("gguf", "removed the converter");
    Ok(())
}

#[tauri::command]
pub async fn gguf_inspect(path: String) -> Result<SourceModel, String> {
    gguf_convert::inspect(&folder(&path))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufConvertResult {
    /// The id to load it with.
    pub id: String,
    pub label: String,
    /// The model can look at pictures, but that part could not be converted.
    pub picture_part_failed: bool,
}

/// Errors are `code: detail` where the screen has its own words for the code.
#[tauri::command]
pub async fn gguf_convert(
    state: State<'_, AppState>,
    path: String,
    name: String,
    quant: String,
    on_progress: Channel<InstallProgress>,
) -> Result<GgufConvertResult, String> {
    if quant != "q4_0" && quant != "q8_0" {
        return Err(format!("unknown precision \"{quant}\""));
    }
    let source = folder(&path);
    let model = gguf_convert::inspect(&source)?;
    if let Some(problem) = model.problem {
        return Err(format!("{problem}: {}", model.about.unwrap_or_default()));
    }
    let name = gguf_convert::clean_name(if name.trim().is_empty() { &model.name } else { &name });

    let guard = state.transfer.begin()?;
    let sink = progress_sink(on_progress);
    let app_log = state.log.clone();
    let log = move |line: &str| app_log("gguf", line);
    let tool = Tool::new(tool_dir());
    log(&format!("converting {} ({quant})", model.model_type.as_deref().unwrap_or("model")));

    let out_dir = tool_dir().join("out");
    let result = async {
        tool.ensure(&sink, guard.cancel.clone(), &log).await?;
        // Also clears what an interrupted run left.
        let _ = std::fs::remove_dir_all(&out_dir);
        std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
        // On Snapdragon GenieX makes its own copy before this one goes.
        let geniex = GeniexLocalAdapter::find_exe();
        let once = if quant == "q4_0" { model.q4_bytes } else { model.q8_bytes };
        gguf_convert::need_space(&out_dir, once * if geniex.is_some() { 2 } else { 1 } + 500_000_000)?;

        // Chosen before the files are written, because the lists show the file names.
        let name = match &geniex {
            Some(_) => {
                let taken: Vec<String> = state
                    .local
                    .list_models()
                    .await?
                    .iter()
                    .filter_map(|m| m["name"].as_str().map(str::to_lowercase))
                    .collect();
                gguf_convert::free_name(&name, |n| geniex_id(n).is_ok_and(|id| taken.contains(&id)))
            }
            None => gguf_convert::unused_name(state.x64.models_dir(), &name, &quant),
        };

        let done = tool.convert(&source, &out_dir, &name, &quant, &sink, guard.cancel.clone(), &log).await?;
        let label = done.files.first().map(|f| f.trim_end_matches(".gguf").to_string()).unwrap_or_default();
        let id = match geniex {
            Some(exe) => {
                let id = geniex_id(&name)?;
                let spec = PullSpec {
                    name: id.clone(),
                    hub: Some("localfs".into()),
                    local_path: Some(out_dir.clone()),
                    model_type: Some(if done.files.len() > 1 { "vlm" } else { "llm" }.into()),
                    ..Default::default()
                };
                geniex_cli::pull(&exe, &spec, guard.cancel.clone(), |line, pct| {
                    log(line);
                    sink(InstallProgress {
                        stage: "pull".into(),
                        downloaded: pct.unwrap_or(0) as u64,
                        total: pct.map(|_| 100),
                        message: "Adding it to GenieX".into(),
                    });
                })
                .await?;
                id
            }
            None => gguf_convert::add_to_models(state.x64.models_dir(), &out_dir, &name, &done.files)?,
        };
        Ok::<_, String>(GgufConvertResult { id, label, picture_part_failed: done.warning.is_some() })
    }
    .await;
    let _ = std::fs::remove_dir_all(&out_dir);
    match &result {
        Ok(r) => log(&format!("converted: {}", r.id)),
        Err(e) => log(&format!("conversion stopped: {e}")),
    }
    result
}
