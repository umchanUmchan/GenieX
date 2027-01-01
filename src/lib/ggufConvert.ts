import type { SourceModel } from "../types/studio";

export type Quant = "q4_0" | "q8_0";

/** What the first use downloads, and what it then takes on the disk. */
export const TOOL_DOWNLOAD = "180 MB";
export const TOOL_ON_DISK = "0.7 GB";

const PROBLEMS: Record<string, [ko: string, en: string]> = {
  lora: [
    "추가 학습한 조각(LoRA)만 들어 있습니다. 학습 도구에서 원래 모델{about}과 합쳐 저장한 폴더를 골라 주세요. Unsloth는 save_pretrained_merged, PEFT는 merge_and_unload입니다.",
    "This folder only has the fine-tuned part (LoRA). Merge it with its base model{about} in your training tool and pick that folder: save_pretrained_merged in Unsloth, merge_and_unload in PEFT.",
  ],
  "already-gguf": [
    "이미 GGUF입니다. 아래의 GGUF 가져오기를 쓰세요.",
    "This is already a GGUF. Use Import GGUF below.",
  ],
  "no-weights": [
    "모델 파일(.safetensors)이 없습니다. config.json과 model.safetensors가 함께 있는 폴더를 골라 주세요.",
    "There is no model file (.safetensors) here. Pick the folder that holds config.json and model.safetensors.",
  ],
  "no-config": ["config.json이 없습니다. 모델을 저장한 폴더 전체가 필요합니다.", "config.json is missing. The whole saved model folder is needed."],
  "no-tokenizer": [
    "토크나이저 파일(tokenizer.json)이 없습니다. 학습 도구에서 토크나이저도 같은 폴더에 저장해 주세요.",
    "The tokenizer (tokenizer.json) is missing. Save it from your training tool into the same folder.",
  ],
  arch: ["이 변환 도구가 모르는 모델 종류입니다{about}.", "The converter does not know this type of model{about}."],
  quantized: [
    "4비트나 8비트(bitsandbytes)로 줄여 저장한 모델은 바꿀 수 없습니다. 16비트로 합쳐 저장한 폴더를 골라 주세요.",
    "A model saved in 4 or 8 bits (bitsandbytes) cannot be converted. Pick a folder saved and merged in 16 bits.",
  ],
  "own-code": [
    "이 모델은 폴더 안의 프로그램을 실행해야 열립니다. 안전을 위해 실행하지 않았습니다.",
    "This model only opens by running a program inside its folder. For your safety it was not run.",
  ],
  tokenizer: [
    "이 모델의 토크나이저를 변환 도구가 모릅니다. 학습할 때 토크나이저를 바꿨다면 원래 것으로 저장해 보세요.",
    "The converter does not know this model's tokenizer. If training changed it, try saving the original one.",
  ],
  disk: ["디스크 공간이 모자랍니다. 약 {detail} GB가 비어 있어야 합니다.", "Not enough disk space. About {detail} GB must be free."],
  memory: [
    "메모리가 모자랍니다. 다른 프로그램과 불러온 모델을 닫고 다시 해 보세요.",
    "Not enough memory. Close other programs and the loaded model, then try again.",
  ],
  "vc-runtime": [
    "Windows에 Microsoft Visual C++ 재배포 패키지(x64)가 없습니다. 설치한 뒤 다시 해 보세요: https://aka.ms/vs/17/release/vc_redist.x64.exe",
    "The Microsoft Visual C++ Redistributable (x64) is missing. Install it and try again: https://aka.ms/vs/17/release/vc_redist.x64.exe",
  ],
  setup: [
    "변환 도구를 준비하지 못했습니다. 인터넷 연결을 확인하고 다시 해 보세요. 자세한 내용은 로그에 있습니다.",
    "The converter could not be set up. Check the internet connection and try again. The log has the details.",
  ],
  failed: ["바꾸지 못했습니다. 자세한 내용은 로그에 있습니다.", "The conversion failed. The log has the details."],
};

/** `code` or `code: detail` in the user's words; anything else stays as it is. */
export function convertProblem(error: string, ko: boolean): string {
  const [, code, detail] = /^([a-z-]+)(?::\s*([\s\S]*))?$/.exec(error.replace(/^Error: /, "")) ?? [];
  const words = code ? PROBLEMS[code] : undefined;
  if (!words) return error;
  return words[ko ? 0 : 1].replace("{about}", detail ? ` (${detail})` : "").replace("{detail}", detail ?? "");
}

export function sourceProblem(m: SourceModel, ko: boolean): string | null {
  return m.problem ? convertProblem(`${m.problem}: ${m.about ?? ""}`, ko) : null;
}

/** "2.4 GB", or "420 MB" below one gigabyte. */
export function sizeText(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}
