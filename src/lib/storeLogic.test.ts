import { describe, expect, it } from "vitest";
import {
  modelBillions,
  modelFamily,
  isOneForAll,
  bestDecodeByContext,
  canonicalModelName,
  chipsetLabel,
  entryView,
  fmtBytes,
  fmtParams,
  geniexHasQuant,
  installedModels,
  modelsForTarget,
  noModelFor,
  progressPercent,
  replacementModel,
} from "./storeLogic";
import type { CatalogEntry, StoreSnapshot } from "../types/studio";

const gguf: CatalogEntry = {
  id: "gguf:unsloth/Qwen3-4B-GGUF",
  name: "Qwen3 4B",
  publisher: "Qwen / Unsloth",
  source: "hf-gguf",
  kind: "llm",
  repo: "unsloth/Qwen3-4B-GGUF",
  quants: ["Q4_0", "Q8_0"],
  defaultQuant: "Q4_0",
  paramsB: 4,
  capabilities: ["text"],
  note: "",
  installedQuants: [{ quant: "Q4_0", id: "local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf" }],
};
const aihub: CatalogEntry = {
  id: "aihub:qwen3_4b",
  name: "Qwen3 4B",
  publisher: "Qualcomm AI Hub",
  source: "aihub",
  kind: "llm",
  pullName: "ai-hub-models/Qwen3-4B",
  aihubId: "qwen3_4b",
  paramsB: 4,
  capabilities: ["text"],
  note: "",
};

function snap(over: Partial<StoreSnapshot>): StoreSnapshot {
  return {
    catalog: { schema: 1, entries: [gguf, aihub] },
    platform: "x64",
    modelsDir: "C:\\m",
    ggufs: [],
    geniexFound: false,
    geniexModels: null,
    geniexError: null,
    ...over,
  };
}

describe("entryView on an x64 PC", () => {
  it("runs a downloaded GGUF on the x64 target", () => {
    const v = entryView(gguf, snap({}), "x64");
    expect(v).toMatchObject({ installed: true, action: "download", npuQuant: true, blocker: null });
    expect(v.modelId).toBe("local-gguf/unsloth__Qwen3-4B-GGUF/Qwen3-4B-Q4_0.gguf");
  });

  it("reports a quant that is not downloaded", () => {
    const v = entryView(gguf, snap({}), "x64", "Q8_0");
    expect(v).toMatchObject({ installed: false, modelId: null, npuQuant: false });
    expect(v.installedQuants).toEqual(["Q4_0"]);
  });

  it("explains why the x64 download cannot run on the GenieX target", () => {
    const v = entryView(gguf, snap({}), "wos");
    expect(v.installed).toBe(true);
    expect(v.modelId).toBeNull();
    expect(v.blocker).toMatch(/x64/);
  });

  it("offers NPU bundles as download-only", () => {
    const v = entryView(aihub, snap({}), "x64");
    expect(v).toMatchObject({ installed: false, action: "bundle-only", modelId: null });
    expect(v.blocker).toMatch(/Snapdragon/);
  });
});

describe("entryView on Windows on Snapdragon with geniex", () => {
  const s = snap({
    platform: "wos",
    geniexFound: true,
    geniexModels: [
      { name: "ai-hub-models/Qwen3-4B", precisions: ["w4a16"] },
      { name: "unsloth/Qwen3-4B-GGUF", precisions: ["Q4_0"] },
      { name: "local/qwen3_4b_instruct_2507" },
    ],
  });

  it("matches AI Hub models by pull name", () => {
    expect(entryView(aihub, s, "wos")).toMatchObject({ installed: true, action: "pull", modelId: "ai-hub-models/Qwen3-4B" });
  });

  it("matches the qualcomm/ name geniex lists for an ai-hub-models/ pull", () => {
    const listed = snap({ platform: "wos", geniexFound: true, geniexModels: [{ name: "qualcomm/Qwen3-4B" }] });
    const v = entryView(aihub, listed, "wos");
    expect(v).toMatchObject({ installed: true, modelId: "qualcomm/Qwen3-4B", installedName: "qualcomm/Qwen3-4B" });
  });

  it("canonicalizes names like the GenieX SDK", () => {
    expect(canonicalModelName("ai-hub-models/Qwen3-4B")).toBe("qualcomm/Qwen3-4B");
    expect(canonicalModelName("AI-HUB-MODELS/Qwen3-4B")).toBe("qualcomm/Qwen3-4B");
    expect(canonicalModelName("Qwen3-4B")).toBe("qualcomm/Qwen3-4B");
    expect(canonicalModelName("unsloth/Qwen3-4B-GGUF")).toBe("unsloth/Qwen3-4B-GGUF");
    expect(canonicalModelName("local/my-bundle")).toBe("local/my-bundle");
  });

  it("finds an imported bundle by its local/<aihubId> name", () => {
    const e = { ...aihub, pullName: "ai-hub-models/Qwen3-4B-Instruct-2507", aihubId: "qwen3_4b_instruct_2507" };
    expect(entryView(e, s, "wos").modelId).toBe("local/qwen3_4b_instruct_2507");
  });

  it("builds repo:precision ids and checks the precision", () => {
    expect(entryView(gguf, s, "wos").modelId).toBe("unsloth/Qwen3-4B-GGUF:Q4_0");
    expect(entryView(gguf, s, "wos", "Q8_0")).toMatchObject({ installed: false, modelId: null });
    expect(entryView(gguf, s, "wos").installedQuants).toEqual(["Q4_0"]);
  });

  it("blocks running a GenieX model on the x64 target", () => {
    expect(entryView(aihub, s, "x64")).toMatchObject({ installed: true, modelId: null });
    expect(entryView(aihub, s, "x64").blocker).toMatch(/GenieX Local/);
  });

  it("says so when the CLI is missing", () => {
    const v = entryView(aihub, snap({ platform: "wos", geniexFound: false }), "wos");
    expect(v.blocker).toMatch(/geniex CLI/);
  });
});

describe("Explorer models in live mode", () => {
  const models = installedModels({
    ggufs: [{ id: "local-gguf/a/a-Q4_0.gguf", fileName: "a-Q4_0.gguf", sizeGb: 1.5 }] as never,
    geniexModels: [
      { name: "unsloth/Qwen3-0.6B-GGUF", size: 4e8, runtime: "llama_cpp", type: "llm" },
      { name: "qualcomm/Gemma-4-E4B-it", size: 1e10, runtime: "qairt", type: "vlm" },
      { name: "qualcomm/Qwen3-4B-Instruct-2507", size: 3e9, runtime: "qairt", type: "llm" },
    ],
  });

  it("marks a local GGUF that takes pictures", () => {
    const list = installedModels({
      ggufs: [{ id: "a", fileName: "a.gguf", vision: true }, { id: "b", fileName: "b.gguf", vision: false }] as never,
      geniexModels: null,
    });
    expect(list.map((m) => m.capabilities.includes("Vision"))).toEqual([true, false]);
  });

  it("lists only what is on the PC, NPU bundles first and then the smallest", () => {
    expect(models.map((m) => m.displayName)).toEqual([
      "a-Q4_0",
      "Qwen3-4B-Instruct-2507",
      "Gemma-4-E4B-it",
      "Qwen3-0.6B-GGUF",
    ]);
    expect(models.every((m) => m.installed)).toBe(true);
    expect(installedModels({ ggufs: [], geniexModels: null })).toEqual([]);
  });

  it("offers each engine only the models it can run", () => {
    expect(modelsForTarget(models, "x64").map((m) => m.id)).toEqual(["local-gguf/a/a-Q4_0.gguf"]);
    expect(modelsForTarget(models, "wos").map((m) => m.id)).not.toContain("local-gguf/a/a-Q4_0.gguf");
    expect(modelsForTarget(models, "remote")).toHaveLength(4);
  });

  it("replaces a selection that is not on the PC, and keeps one that is", () => {
    const wos = modelsForTarget(models, "wos");
    expect(replacementModel("ai-hub-models/Qwen2.5-VL-7B-Instruct", wos)?.id).toBe("qualcomm/Qwen3-4B-Instruct-2507");
    expect(replacementModel("ai-hub-models/Qwen3-4B-Instruct-2507", wos)).toBeUndefined();
    expect(replacementModel("unsloth/Qwen3-0.6B-GGUF:Q4_0", wos)).toBeUndefined();
    expect(replacementModel("anything", [])).toBeUndefined();
  });

  it("knows when there is no model to show as selected", () => {
    const pc = { models: [], catalogLoaded: true, live: true };
    expect(noModelFor(pc, "x64")).toBe(true);
    expect(noModelFor(pc, "wos")).toBe(true);
    // A model for the other engine does not count.
    expect(noModelFor({ ...pc, models: modelsForTarget(models, "wos") }, "x64")).toBe(true);
    expect(noModelFor({ ...pc, models }, "x64")).toBe(false);
    // Not checked yet, a remote host's own models, and the simulator keep the stored name.
    expect(noModelFor({ ...pc, catalogLoaded: false }, "x64")).toBe(false);
    expect(noModelFor(pc, "remote")).toBe(false);
    expect(noModelFor({ ...pc, live: false }, "x64")).toBe(false);
  });
});

describe("helpers", () => {
  it("reads the size of a model from its name", () => {
    const names = ["local-gguf/Qwen3-4B-Q4_0", "qualcomm/Qwen3-1.7B", "unsloth/gemma-3-270m-it", "google/gemma-4-26B-A4B-it", "my-model"];
    expect(names.map(modelBillions)).toEqual([4, 1.7, 0.27, 26, null]);
    const same = ["local-gguf/Qwen3-4B-Q4_0", "qualcomm/Qwen3-4B-Instruct-2507", "Qwen/Qwen3-8B-GGUF:Q4_0", "Qwen3 8B", "Qwen3-VL-2B-Instruct-Q4_0"];
    expect(same.map(modelFamily)).toEqual(same.map(() => "qwen3"));
    const others = ["Gemma-4-E4B-it", "Qwen3.5-4B-Q4_K_M", "Qwen2.5-Coder-7B", "Qwen3_1.7B", "my-model"];
    expect(others.map(modelFamily)).toEqual(["gemma-4", "qwen3.5", "qwen2.5-coder", "qwen3", null]);
  });
  it("treats a row without precisions as present", () => {
    expect(geniexHasQuant({ name: "a" }, "Q4_0")).toBe(true);
    expect(geniexHasQuant({ name: "a", precisions: ["q4_0"] }, "Q4_0")).toBe(true);
    expect(geniexHasQuant(undefined, "Q4_0")).toBe(false);
  });

  it("computes progress percentages", () => {
    const p = (downloaded: number, total: number | null) => ({ stage: "download", downloaded, total, message: "" });
    expect(progressPercent(p(50, 200))).toBe(25);
    expect(progressPercent(p(300, 200))).toBe(100);
    expect(progressPercent(p(1, null))).toBeNull();
    expect(progressPercent(p(1, 0))).toBeNull();
  });

  it("formats sizes, params and chipsets", () => {
    expect(fmtBytes(0)).toBe("0 B");
    expect(fmtBytes(1536)).toBe("1.5 KiB");
    expect(fmtBytes(4 * 1024 ** 3)).toBe("4.0 GiB");
    expect(fmtParams(4)).toBe("4B");
    expect(fmtParams(1.7)).toBe("1.7B");
    expect(fmtParams(0.6)).toBe("600M");
    expect(chipsetLabel("qualcomm-snapdragon-x-elite")).toBe("Snapdragon X Elite");
    expect(chipsetLabel("qualcomm-snapdragon-x2-elite")).toBe("Snapdragon X2 Elite");
    expect(chipsetLabel("qualcomm-snapdragon-x-plus-8-core")).toBe("Snapdragon X Plus 8 Core");
  });

  it("keeps the best decode speed per context length", () => {
    expect(
      bestDecodeByContext([
        { contextLength: 4096, decodeTps: 12.9 },
        { contextLength: 512, decodeTps: null },
        { contextLength: 1024, decodeTps: 19.4 },
        { contextLength: 1024, decodeTps: 21 },
      ]),
    ).toEqual([
      { contextLength: 1024, decodeTps: 21 },
      { contextLength: 4096, decodeTps: 12.9 },
    ]);
  });
  it("knows the model for everything by any of its names", () => {
    for (const id of ["gguf:unsloth/Qwen3.5-4B-GGUF", "local-gguf/unsloth__Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_0.gguf", "Qwen3.5 4B"]) expect(isOneForAll(id)).toBe(true);
    for (const id of ["Qwen3-4B-Q4_0", "Qwen3.5-0.8B-Q4_0", "Qwen3-VL-4B-Instruct", "Qwen3.5-14B"]) expect(isOneForAll(id)).toBe(false);
  });
});
