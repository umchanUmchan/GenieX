import { describe, expect, it } from "vitest";
import catalog from "../../src-tauri/models.catalog.json";
import type { CatalogEntry, ModelCatalogEntry, RuntimeStatus, StoreSnapshot } from "../types/studio";
import { attachmentLabelKo, modelPicks, modelTitle, noticeKo, setupStage, stageKo } from "./beginner";
import { attachmentLabel } from "./audioRouter";

const runtime = (x64: boolean, geniex: boolean) => ({ x64: { ready: x64 }, geniex: { detected: geniex } }) as RuntimeStatus;
const model = { id: "qualcomm/Qwen3-4B", displayName: "Qwen3-4B" } as ModelCatalogEntry;
const snap = (patch: Partial<StoreSnapshot>): StoreSnapshot => ({
  catalog: { schema: 1, entries: catalog.entries as unknown as CatalogEntry[] },
  platform: "wos",
  modelsDir: "",
  ggufs: [],
  geniexFound: true,
  geniexModels: [],
  geniexError: null,
  ...patch,
});

describe("setup stage", () => {
  const base = { target: "wos" as const, catalogLoaded: true, offered: [model] };
  it("waits for both probes before asking for anything", () => {
    expect(setupStage({ ...base, runtime: null })).toBe("checking");
    expect(setupStage({ ...base, runtime: runtime(false, true), catalogLoaded: false, offered: [] })).toBe("checking");
  });
  it("asks for the engine of this target, then for a model", () => {
    expect(setupStage({ ...base, runtime: runtime(true, false) })).toBe("engine");
    expect(setupStage({ ...base, target: "x64", runtime: runtime(false, true) })).toBe("engine");
    expect(setupStage({ ...base, runtime: runtime(false, true), offered: [] })).toBe("model");
    expect(setupStage({ ...base, runtime: runtime(false, true) })).toBe("ready");
  });
});

describe("model picks", () => {
  it("offers three open models of the catalog on each platform", () => {
    for (const s of [modelPicks(snap({}), "wos"), modelPicks(snap({ platform: "x64", geniexFound: false, geniexModels: null }), "x64")]) {
      expect(s).toHaveLength(3);
      expect(s.every((p) => !p.entry.gated)).toBe(true);
    }
  });
  it("leaves out what is installed or cannot be obtained", () => {
    const installed = modelPicks(snap({ geniexModels: [{ name: "qualcomm/Qwen3-4B-Instruct-2507" }] }), "wos");
    expect(installed.map((p) => p.entry.id)).not.toContain("aihub:qwen3_4b_instruct_2507");
    expect(installed).toHaveLength(2);
    expect(modelPicks(snap({ geniexFound: false, geniexModels: null }), "wos")).toEqual([]);
    expect(modelPicks(snap({}), "remote")).toEqual([]);
  });
});

describe("Korean wording", () => {
  it("names the model in use", () => {
    expect(modelTitle([model], "ai-hub-models/Qwen3-4B")).toBe("Qwen3-4B");
    expect(modelTitle([], "unsloth/Some-Model")).toBe("Some-Model");
  });
  it("translates the labels the router writes", () => {
    expect(attachmentLabelKo(attachmentLabel({ images: 2, audio: { route: "native", seconds: 3.14 } })!)).toBe("사진 2장 + 음성 3.1초");
    expect(attachmentLabelKo(attachmentLabel({ images: 0, audio: { route: "stt", seconds: 12 } })!)).toBe("음성 12초");
  });
  it("keeps the cause of an unknown failure", () => {
    expect(noticeKo({ ok: false, text: "disk full" })).toContain("disk full");
    expect(noticeKo({ ok: true, code: "cancelled", text: "x: cancelled" })).not.toContain("cancelled");
    expect(stageKo("download", 40)).toBe("내려받는 중 40%");
    expect(stageKo("something-new", null)).toBe("진행 중");
  });
});
