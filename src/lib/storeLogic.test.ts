import { describe, expect, it } from "vitest";
import {
  bestDecodeByContext,
  canonicalModelName,
  chipsetLabel,
  entryView,
  fmtBytes,
  fmtParams,
  geniexHasQuant,
  progressPercent,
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

describe("helpers", () => {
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
});
