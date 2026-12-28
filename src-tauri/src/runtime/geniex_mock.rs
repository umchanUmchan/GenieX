use crate::runtime::{ModelCatalogEntry, StreamChunk};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::time::sleep;

pub fn default_catalog() -> Vec<ModelCatalogEntry> {
    vec![
        ModelCatalogEntry {
            id: "ai-hub-models/Qwen2.5-VL-7B-Instruct".to_string(),
            display_name: "Qwen 2.5 VL 7B Instruct".to_string(),
            category: "aihub".to_string(),
            lane: "QAIRT NPU".to_string(),
            capabilities: vec![
                "Text".to_string(),
                "Vision".to_string(),
                "STT-Assisted".to_string(),
            ],
            est_ram_gb: 5.4,
            installed: true,
        },
        ModelCatalogEntry {
            id: "ai-hub-models/Qwen3-4B-Instruct-2507".to_string(),
            display_name: "Qwen 3 4B Instruct".to_string(),
            category: "aihub".to_string(),
            lane: "QAIRT NPU".to_string(),
            capabilities: vec![
                "Text".to_string(),
                "Reasoning".to_string(),
                "STT-Assisted".to_string(),
            ],
            est_ram_gb: 3.1,
            installed: true,
        },
        ModelCatalogEntry {
            id: "ai-hub-models/whisper_large_v3_turbo".to_string(),
            display_name: "Whisper Large v3 Turbo".to_string(),
            category: "aihub".to_string(),
            lane: "QNN EP 2.x".to_string(),
            capabilities: vec![
                "STT".to_string(),
                "HTP Static".to_string(),
                "EPContext Cache".to_string(),
            ],
            est_ram_gb: 1.2,
            installed: true,
        },
        ModelCatalogEntry {
            id: "google/gemma-4-E2B-it-qat-q4_0-gguf".to_string(),
            display_name: "Gemma 4 E2B QAT (Q4_0)".to_string(),
            category: "gguf".to_string(),
            lane: "llama_cpp / x64".to_string(),
            capabilities: vec![
                "Audio-Native".to_string(),
                "Vision".to_string(),
                "Text".to_string(),
            ],
            est_ram_gb: 2.8,
            installed: false,
        },
        ModelCatalogEntry {
            id: "Qwen/Qwen3-4B-GGUF".to_string(),
            display_name: "Qwen 3 4B (Shared GGUF)".to_string(),
            category: "gguf".to_string(),
            lane: "Shared GGUF".to_string(),
            capabilities: vec![
                "WoS HTP".to_string(),
                "x64 Vulkan".to_string(),
                "Text".to_string(),
            ],
            est_ram_gb: 2.9,
            installed: true,
        },
        ModelCatalogEntry {
            id: "local/custom_oem_llama3_bundle".to_string(),
            display_name: "Custom OEM Genie Bundle".to_string(),
            category: "local".to_string(),
            lane: "Offline Bundle".to_string(),
            capabilities: vec!["serialized.bin".to_string(), "Offline".to_string()],
            est_ram_gb: 4.6,
            installed: true,
        },
    ]
}

pub async fn stream_mock_response(
    target: &str,
    model_id: &str,
    prompt: &str,
    has_image: bool,
    has_audio: bool,
    on_chunk: Channel<StreamChunk>,
) -> Result<(), String> {
    let (ttft_delay_ms, token_delay_ms, badge) = match target {
        "wos" => (115u64, 21u64, "GenieX Local · Hexagon NPU (QAIRT)"),
        "remote" => (134u64, 23u64, "Remote GenieX · PIN Bridge (NPU)"),
        _ => (360u64, 52u64, "x64 Compat Engine · Vulkan/CPU"),
    };

    let modality_note = match (has_image, has_audio) {
        (true, true) => "[Multimodal: Base64 Image + Whisper STT]",
        (true, false) => "[Vision: Base64 image_url]",
        (false, true) => "[Audio: Whisper STT -> LLM]",
        (false, false) => "[Text]",
    };

    let response = format!(
        "{modality_note} `{model_id}` 모델이 `{badge}` 타겟으로 Rust Tauri IPC Channel을 통해 스트리밍되었습니다.\n\n요청 요약: \"{prompt}\"\n\n현재 M0 단계에서는 Mock GenieX 어댑터가 실제 IPC 스트리밍과 TTFT/Decode 계측 파이프라인을 검증하며, M1에서 실제 `geniex serve` 및 AppData `llama-server` 프로세스와 연결됩니다."
    );

    let started = Instant::now();
    sleep(Duration::from_millis(ttft_delay_ms)).await;
    let ttft_ms = started.elapsed().as_millis() as u64;

    let parts: Vec<&str> = response.split_inclusive(' ').collect();
    let decode_start = Instant::now();

    for (idx, piece) in parts.iter().enumerate() {
        sleep(Duration::from_millis(token_delay_ms)).await;
        let elapsed_s = decode_start.elapsed().as_secs_f64().max(0.001);
        let tps = ((idx + 1) as f64 / elapsed_s * 10.0).round() / 10.0;

        on_chunk
            .send(StreamChunk {
                token: (*piece).to_string(),
                done: false,
                ttft_ms: Some(ttft_ms),
                decode_tps: Some(tps),
                engine_badge: badge.to_string(),
                reasoning: String::new(),
                prompt_tps: None,
                truncated: false,
                error: None,
                total_tokens: idx + 1,
                ..Default::default()
            })
            .map_err(|e| e.to_string())?;
    }

    let elapsed_s = decode_start.elapsed().as_secs_f64().max(0.001);
    let final_tps = (parts.len() as f64 / elapsed_s * 10.0).round() / 10.0;

    on_chunk
        .send(StreamChunk {
            token: String::new(),
            done: true,
            ttft_ms: Some(ttft_ms),
            decode_tps: Some(final_tps),
            engine_badge: badge.to_string(),
            reasoning: String::new(),
            prompt_tps: None,
            truncated: false,
            error: None,
            total_tokens: parts.len(),
            ..Default::default()
        })
        .map_err(|e| e.to_string())?;

    Ok(())
}
