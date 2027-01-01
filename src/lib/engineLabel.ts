/** What runs a model. The engine follows from the kind of model, so the choice of a model is the choice of an engine. */
import type { Language } from "../types/studio";

export interface EngineLabel {
  name: string;
  about: string;
}

/**
 * @param aihub compiled by Qualcomm AI Hub, not a GGUF file
 * @param snapdragon this PC is one, where GenieX can run a GGUF on the NPU too
 */
export function engineLabel(aihub: boolean, snapdragon: boolean, language: Language): EngineLabel {
  const ko = language === "ko";
  if (aihub) {
    return {
      name: "AI Hub · QAIRT",
      about: ko
        ? `Qualcomm이 스냅드래곤 NPU에 맞춰 준비한 모델입니다. ${snapdragon ? "NPU에서만 실행됩니다." : "이 PC에서는 실행되지 않고, 파일만 받아 둘 수 있습니다."}`
        : `Prepared by Qualcomm for the Snapdragon NPU. ${snapdragon ? "Runs on the NPU only." : "It does not run on this PC, where you can only download the files."}`,
    };
  }
  return {
    name: "GGUF · llama.cpp",
    about: ko
      ? `여러 PC에서 널리 쓰는 형식의 모델입니다. ${snapdragon ? "이 PC에서는 NPU나 CPU로" : "이 PC에서는 CPU나 GPU로"} 실행됩니다.`
      : `In a format that many kinds of PCs use. Runs on the ${snapdragon ? "NPU or the CPU" : "CPU or a GPU"} of this PC.`,
  };
}
