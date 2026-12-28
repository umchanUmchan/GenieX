//! What a loaded model can take as input. The UI uses it to gate the image and audio
//! controls, and `stream_chat` uses it to refuse inputs the model would silently drop
//! (a vision-only VLM) or reject (QAIRT bundles fail audio with error -201201).

use serde::Serialize;
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// `None` means "cannot tell": the input is let through and the server decides.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCaps {
    pub vision: Option<bool>,
    pub audio: Option<bool>,
    /// Why the answer is what it is, shown in tooltips.
    pub reason: String,
}

impl ModelCaps {
    pub fn unknown(reason: &str) -> Self {
        Self { vision: None, audio: None, reason: reason.to_string() }
    }
}

/// Rejects attachments the model cannot use. Unknown capability is not a rejection.
pub fn check_inputs(caps: &ModelCaps, images: usize, audios: usize) -> Result<(), String> {
    if images > 0 && caps.vision == Some(false) {
        return Err(format!(
            "UNSUPPORTED_INPUT: this model has no vision encoder, so the image would be ignored ({}). \
             Pick a VLM or remove the image.",
            caps.reason
        ));
    }
    if audios > 0 && caps.audio == Some(false) {
        return Err(format!(
            "UNSUPPORTED_INPUT: this model has no audio encoder ({}). Attach audio through the \
             speech-to-text route or pick a model with a Conformer audio encoder.",
            caps.reason
        ));
    }
    Ok(())
}

// ---- GGUF projector metadata ------------------------------------------------

#[derive(Debug, Default, PartialEq)]
pub struct ProjectorInfo {
    pub vision: bool,
    pub audio: bool,
    pub projector_type: Option<String>,
}

fn read_u32(r: &mut impl Read) -> std::io::Result<u32> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b)?;
    Ok(u32::from_le_bytes(b))
}
fn read_u64(r: &mut impl Read) -> std::io::Result<u64> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b)?;
    Ok(u64::from_le_bytes(b))
}

fn scalar_size(ty: u32) -> Option<u64> {
    match ty {
        0 | 1 | 7 => Some(1),
        2 | 3 => Some(2),
        4..=6 => Some(4),
        10..=12 => Some(8),
        _ => None,
    }
}

fn bad(msg: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, msg.to_string())
}

fn skip_value(r: &mut (impl Read + Seek), ty: u32, depth: u8) -> std::io::Result<()> {
    if let Some(n) = scalar_size(ty) {
        r.seek(SeekFrom::Current(n as i64))?;
        return Ok(());
    }
    match ty {
        8 => {
            let len = read_u64(r)?;
            r.seek(SeekFrom::Current(len as i64))?;
            Ok(())
        }
        9 => {
            if depth > 3 {
                return Err(bad("array nesting too deep"));
            }
            let elem = read_u32(r)?;
            let count = read_u64(r)?;
            if let Some(n) = scalar_size(elem) {
                r.seek(SeekFrom::Current((n.saturating_mul(count)) as i64))?;
            } else {
                for _ in 0..count {
                    skip_value(r, elem, depth + 1)?;
                }
            }
            Ok(())
        }
        _ => Err(bad("unknown GGUF value type")),
    }
}

/// Reads `clip.has_vision_encoder`, `clip.has_audio_encoder` and `clip.projector_type`
/// from a multimodal projector GGUF without loading its tensors.
pub fn read_projector_info(path: &Path) -> std::io::Result<ProjectorInfo> {
    let mut r = std::io::BufReader::new(std::fs::File::open(path)?);
    let mut magic = [0u8; 4];
    r.read_exact(&mut magic)?;
    if &magic != b"GGUF" {
        return Err(bad("not a GGUF file"));
    }
    let version = read_u32(&mut r)?;
    if !(2..=3).contains(&version) {
        return Err(bad("unsupported GGUF version"));
    }
    let _tensors = read_u64(&mut r)?;
    let kvs = read_u64(&mut r)?;
    if kvs > 100_000 {
        return Err(bad("implausible metadata count"));
    }
    let mut info = ProjectorInfo::default();
    let mut saw_vision_key = false;
    for _ in 0..kvs {
        let key_len = read_u64(&mut r)?;
        if key_len > 512 {
            return Err(bad("metadata key too long"));
        }
        let mut key = vec![0u8; key_len as usize];
        r.read_exact(&mut key)?;
        let key = String::from_utf8_lossy(&key).to_string();
        let ty = read_u32(&mut r)?;
        match (key.as_str(), ty) {
            ("clip.has_vision_encoder", 7) => {
                let mut b = [0u8; 1];
                r.read_exact(&mut b)?;
                info.vision = b[0] != 0;
                saw_vision_key = true;
            }
            ("clip.has_audio_encoder", 7) => {
                let mut b = [0u8; 1];
                r.read_exact(&mut b)?;
                info.audio = b[0] != 0;
            }
            ("clip.projector_type", 8) => {
                let len = read_u64(&mut r)?;
                if len > 256 {
                    return Err(bad("projector type too long"));
                }
                let mut v = vec![0u8; len as usize];
                r.read_exact(&mut v)?;
                info.projector_type = Some(String::from_utf8_lossy(&v).to_string());
            }
            _ => skip_value(&mut r, ty, 0)?,
        }
    }
    // Older projectors predate the `has_*_encoder` keys and are vision-only.
    if !saw_vision_key && !info.audio {
        info.vision = true;
    }
    Ok(info)
}

// ---- per-target capability resolution --------------------------------------

/// x64 Compat Engine: a model is multimodal only when a projector sits next to it.
pub fn caps_for_gguf(model: &Path, catalog_audio: bool) -> ModelCaps {
    let Some(proj) = super::x64_compat::mmproj_for_model(model) else {
        return ModelCaps {
            vision: Some(false),
            audio: Some(false),
            reason: "text-only GGUF (no mmproj projector next to it)".into(),
        };
    };
    match read_projector_info(&proj) {
        Ok(info) => ModelCaps {
            vision: Some(info.vision),
            audio: Some(info.audio),
            reason: format!(
                "projector {}{}",
                proj.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                info.projector_type.map(|t| format!(" ({t})")).unwrap_or_default()
            ),
        },
        // Unreadable metadata: fall back to the catalog's declared capability.
        Err(e) => ModelCaps {
            vision: Some(true),
            audio: if catalog_audio { Some(true) } else { None },
            reason: format!("projector metadata unreadable ({e})"),
        },
    }
}

fn canonical(name: &str) -> String {
    let base = name.split(':').next().unwrap_or(name);
    let lower = base.to_lowercase();
    match lower.split_once('/') {
        None => format!("qualcomm/{lower}"),
        Some(("ai-hub-models", rest)) => format!("qualcomm/{rest}"),
        _ => lower,
    }
}

/// GenieX (WoS): `geniex list` says which models are VLMs and which runtime they use.
pub fn caps_for_geniex(rows: &[Value], model: &str, catalog_audio: bool) -> ModelCaps {
    let wanted = canonical(model);
    let Some(row) = rows
        .iter()
        .find(|r| r["name"].as_str().map(canonical).as_deref() == Some(wanted.as_str()))
    else {
        return ModelCaps::unknown("model is not in `geniex list`");
    };
    let is_vlm = row["type"].as_str().map(|t| t.eq_ignore_ascii_case("vlm"));
    let runtime = row["runtime"].as_str().unwrap_or("").to_lowercase();
    let qairt = runtime.contains("qairt") || runtime.contains("qnn") || runtime.contains("genie");
    ModelCaps {
        vision: is_vlm,
        audio: if qairt {
            Some(false)
        } else if catalog_audio {
            Some(true)
        } else {
            None
        },
        // The same text explains a blocked image and a blocked audio clip.
        reason: match (is_vlm, qairt) {
            (Some(false), _) => format!("text-only model, runtime {runtime}"),
            (_, true) => "QAIRT bundle: no audio encoder".into(),
            _ => format!("runtime {runtime}"),
        },
    }
}

/// Catalog repos that declare audio input (used for GGUF models GenieX serves).
pub fn catalog_has_audio(catalog_json: &str, model: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(catalog_json) else { return false };
    let wanted = model.to_lowercase();
    v["entries"].as_array().into_iter().flatten().any(|e| {
        let audio = e["capabilities"]
            .as_array()
            .map(|c| c.iter().any(|x| x == "audio"))
            .unwrap_or(false);
        let repo = e["repo"].as_str().unwrap_or("").to_lowercase();
        let folder = repo.replace('/', "__");
        audio && !repo.is_empty() && (wanted.contains(&repo) || wanted.contains(&folder))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    /// Writes a minimal projector GGUF with the given metadata and a skippable array/string mix.
    pub fn write_projector(path: &Path, vision: Option<bool>, audio: Option<bool>, ptype: &str) {
        let mut b: Vec<u8> = b"GGUF".to_vec();
        b.extend(3u32.to_le_bytes());
        b.extend(0u64.to_le_bytes());
        let mut kvs: Vec<Vec<u8>> = Vec::new();
        let key = |k: &str| {
            let mut v = (k.len() as u64).to_le_bytes().to_vec();
            v.extend(k.as_bytes());
            v
        };
        let mut general = key("general.architecture");
        general.extend(8u32.to_le_bytes());
        general.extend(4u64.to_le_bytes());
        general.extend(b"clip");
        kvs.push(general);
        let mut arr = key("clip.vision.image_mean");
        arr.extend(9u32.to_le_bytes());
        arr.extend(6u32.to_le_bytes());
        arr.extend(3u64.to_le_bytes());
        for f in [0.5f32, 0.5, 0.5] {
            arr.extend(f.to_le_bytes());
        }
        kvs.push(arr);
        let mut sarr = key("tokenizer.tokens");
        sarr.extend(9u32.to_le_bytes());
        sarr.extend(8u32.to_le_bytes());
        sarr.extend(2u64.to_le_bytes());
        for s in ["a", "bcd"] {
            sarr.extend((s.len() as u64).to_le_bytes());
            sarr.extend(s.as_bytes());
        }
        kvs.push(sarr);
        for (k, v) in [("clip.has_vision_encoder", vision), ("clip.has_audio_encoder", audio)] {
            if let Some(v) = v {
                let mut e = key(k);
                e.extend(7u32.to_le_bytes());
                e.push(v as u8);
                kvs.push(e);
            }
        }
        let mut pt = key("clip.projector_type");
        pt.extend(8u32.to_le_bytes());
        pt.extend((ptype.len() as u64).to_le_bytes());
        pt.extend(ptype.as_bytes());
        kvs.push(pt);
        b.extend((kvs.len() as u64).to_le_bytes());
        for k in kvs {
            b.extend(k);
        }
        std::fs::File::create(path).unwrap().write_all(&b).unwrap();
    }

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("gx-caps-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn reads_projector_flags_past_arrays_and_strings() {
        let d = tmp("flags");
        let p = d.join("mmproj-test.gguf");
        write_projector(&p, Some(true), Some(true), "gemma4a");
        let i = read_projector_info(&p).unwrap();
        assert_eq!((i.vision, i.audio, i.projector_type.as_deref()), (true, true, Some("gemma4a")));
        write_projector(&p, Some(true), Some(false), "qwen3vl");
        let i = read_projector_info(&p).unwrap();
        assert_eq!((i.vision, i.audio), (true, false));
        write_projector(&p, None, None, "mlp");
        assert!(read_projector_info(&p).unwrap().vision, "old projectors are vision-only");
        std::fs::write(&p, b"GGUF\x01\x00\x00\x00").unwrap();
        assert!(read_projector_info(&p).is_err());
        std::fs::write(&p, b"nope").unwrap();
        assert!(read_projector_info(&p).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn gguf_caps_follow_the_projector_next_to_the_model() {
        let d = tmp("gguf");
        let model = d.join("Qwen3-4B-Q4_0.gguf");
        std::fs::write(&model, b"GGUF").unwrap();
        let c = caps_for_gguf(&model, false);
        assert_eq!((c.vision, c.audio), (Some(false), Some(false)));
        assert!(!crate::modelstore::scan_ggufs(&d)[0].vision);

        write_projector(&d.join("mmproj.gguf"), Some(true), Some(false), "qwen3vl");
        assert!(crate::modelstore::scan_ggufs(&d)[0].vision, "the model list says so too");
        let c = caps_for_gguf(&model, false);
        assert_eq!((c.vision, c.audio), (Some(true), Some(false)));

        write_projector(&d.join("mmproj.gguf"), Some(true), Some(true), "gemma4a");
        let c = caps_for_gguf(&model, false);
        assert_eq!((c.vision, c.audio), (Some(true), Some(true)));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn geniex_caps_from_list_rows() {
        let rows = vec![
            json!({"name":"qualcomm/Qwen3-VL-4B-Instruct","type":"vlm","runtime":"qairt"}),
            json!({"name":"qualcomm/Qwen3-4B","type":"llm","runtime":"qairt"}),
            json!({"name":"google/gemma-4-E2B-it-qat-q4_0-gguf","type":"vlm","runtime":"llama.cpp"}),
            json!({"name":"unsloth/other-gguf","type":"vlm","runtime":"llama.cpp"}),
        ];
        let vl = caps_for_geniex(&rows, "ai-hub-models/Qwen3-VL-4B-Instruct", false);
        assert_eq!((vl.vision, vl.audio), (Some(true), Some(false)));
        let llm = caps_for_geniex(&rows, "qualcomm/qwen3-4b:w4a16", false);
        assert_eq!((llm.vision, llm.audio), (Some(false), Some(false)));
        assert_eq!(llm.reason, "text-only model, runtime qairt", "shown for a blocked image too");
        let gemma = caps_for_geniex(&rows, "google/gemma-4-E2B-it-qat-q4_0-gguf", true);
        assert_eq!((gemma.vision, gemma.audio), (Some(true), Some(true)));
        let other = caps_for_geniex(&rows, "unsloth/other-gguf", false);
        assert_eq!((other.vision, other.audio), (Some(true), None));
        assert_eq!(caps_for_geniex(&rows, "nope/none", false).vision, None);
    }

    #[test]
    fn catalog_audio_lookup_matches_repo_and_folder_forms() {
        let json = crate::commands_store::CATALOG_JSON;
        assert!(catalog_has_audio(json, "google/gemma-4-E2B-it-qat-q4_0-gguf"));
        assert!(catalog_has_audio(json, "local-gguf/google__gemma-4-E2B-it-qat-q4_0-gguf/x.gguf"));
        assert!(!catalog_has_audio(json, "unsloth/Qwen3-4B-GGUF"));
    }

    #[test]
    fn input_checks_block_known_gaps_only() {
        let text_only = ModelCaps { vision: Some(false), audio: Some(false), reason: "text-only".into() };
        assert!(check_inputs(&text_only, 1, 0).unwrap_err().starts_with("UNSUPPORTED_INPUT"));
        assert!(check_inputs(&text_only, 0, 1).unwrap_err().contains("audio encoder"));
        assert!(check_inputs(&text_only, 0, 0).is_ok());
        let vision_only = ModelCaps { vision: Some(true), audio: Some(false), reason: String::new() };
        assert!(check_inputs(&vision_only, 2, 0).is_ok());
        assert!(check_inputs(&vision_only, 2, 1).is_err());
        assert!(check_inputs(&ModelCaps::unknown("?"), 3, 3).is_ok());
    }
}
