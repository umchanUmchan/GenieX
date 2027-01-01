import { expect, it } from "vitest";
import { engineLabel } from "./engineLabel";

it("says which engine runs a model and on what", () => {
  expect(engineLabel(true, true, "ko")).toMatchObject({ name: "AI Hub · QAIRT", about: expect.stringContaining("NPU에서만") });
  expect(engineLabel(false, true, "ko")).toMatchObject({ name: "GGUF · llama.cpp", about: expect.stringContaining("NPU나 CPU") });
  expect(engineLabel(true, false, "ko").about).toContain("이 PC에서는 실행되지 않습니다");
  // Only a Snapdragon PC has an NPU the app can use.
  for (const language of ["ko", "en"] as const) expect(engineLabel(false, false, language).about).not.toContain("NPU");
});
