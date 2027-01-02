import { expect, test } from "vitest";
import type { SourceModel } from "../types/studio";
import { convertProblem, sizeText, sourceProblem } from "./ggufConvert";

const model = (problem: string | null, about: string | null = null): SourceModel => ({
  name: "m", modelType: null, sizeBytes: 1, q4Bytes: 1, q8Bytes: 1, vision: false, problem, about,
});

test("a problem is told in the user's language, with what it is about", () => {
  expect(sourceProblem(model(null), true)).toBeNull();
  expect(sourceProblem(model("lora", "Qwen/Qwen3-4B"), true)).toContain("원래 모델 (Qwen/Qwen3-4B)과 합쳐");
  expect(sourceProblem(model("lora"), false)).toContain("its base model in your training tool");
  expect(sourceProblem(model("arch", "MyOwnNet"), false)).toBe("The converter does not know this type of model (MyOwnNet).");
});

test("conversion errors lose their code, others stay readable", () => {
  expect(convertProblem("disk: 3.4", true)).toBe("디스크 공간이 모자랍니다. 약 3.4 GB가 비어 있어야 합니다.");
  expect(convertProblem("Error: own-code: ValueError: The repository\ncontains custom code", false)).not.toContain("ValueError");
  expect(convertProblem("cancelled", true)).toBe("cancelled");
  expect(convertProblem("download failed: timeout", true)).toBe("download failed: timeout");
});

test("sizes", () => {
  expect(sizeText(419_244_256)).toBe("419 MB");
  expect(sizeText(2_384_234_968)).toBe("2.4 GB");
});
