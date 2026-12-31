import { describe, expect, it } from "vitest";
import catalog from "../../src-tauri/models.catalog.json";
import type { CatalogEntry, ModelCatalogEntry, RuntimeStatus, StoreSnapshot } from "../types/studio";
import { attachmentLabelText, chatErrorText, modelPicks, modelTitle, noticeText, setupStage, stageText, updateErrorText } from "./beginner";
import { beginnerText } from "./beginnerText";
import { chatText } from "./chatText";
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
  /** An x64 PC with these models of the catalog on disk, all at Q4_0. */
  const pc = (...installed: string[]) => {
    const s = snap({ platform: "x64", geniexFound: false, geniexModels: null });
    const entries = s.catalog.entries.map((e) => (installed.includes(e.id) ? { ...e, installedQuants: [{ quant: "Q4_0", id: `local-gguf/${e.id}` }] } : e));
    return { ...s, catalog: { ...s.catalog, entries } };
  };
  const BIG = "gguf:unsloth/Qwen3.5-4B-GGUF";
  const TEXT = "gguf:unsloth/Qwen3-4B-GGUF";
  const SMALL = "gguf:unsloth/Qwen3-VL-2B-Instruct-GGUF";
  const ids = (picks: { entry: CatalogEntry }[]) => picks.map((p) => p.entry.id);

  it("offers only open models of the catalog, first the one to start with", () => {
    const first = (picks: { entry: CatalogEntry; kind: string }[]) => {
      expect(picks.every((p) => !p.entry.gated)).toBe(true);
      return picks.map((p) => p.kind);
    };
    expect(first(modelPicks(snap({}), "wos", 32))).toEqual(["daily", "photos", "light"]);
    expect(first(modelPicks(pc(), "x64", 32))).toEqual(["all", "tiny"]);
    expect(first(modelPicks(pc(), "x64", 7.7))).toEqual(["daily", "photosLight", "tiny"]);
  });
  it("leaves out what is installed or cannot be obtained", () => {
    const installed = modelPicks(snap({ geniexModels: [{ name: "qualcomm/Qwen3-4B-Instruct-2507" }] }), "wos", 7.7);
    // The same model from AI Hub is enough: nobody has to download it twice.
    expect(installed.map((p) => p.kind)).toEqual(["photos", "light"]);
    const gguf = "unsloth/Qwen3-4B-Instruct-2507-GGUF";
    expect(modelPicks(snap({}), "wos", 7.7)[0].entry.repo).toBe(gguf);
    expect(modelPicks(snap({ geniexModels: [{ name: gguf, precisions: ["Q4_0"] }] }), "wos", 7.7).map((p) => p.kind)).toEqual(["photos", "light"]);
    expect(modelPicks(snap({ geniexFound: false, geniexModels: null }), "wos", 32)).toEqual([]);
    expect(modelPicks(snap({}), "remote", 32)).toEqual([]);
  });
  it("offers the strong model only next to a usual one, on a PC that can hold it", () => {
    const strong = (name: string, ramGb: number | null) =>
      modelPicks(snap({ geniexModels: [{ name }] }), "wos", ramGb).some((p) => p.kind === "strong");
    expect(strong("qualcomm/Qwen3-4B-Instruct-2507", 15.7)).toBe(true);
    expect(strong("qualcomm/Qwen3-4B-Instruct-2507", 7.7)).toBe(false);
    expect(strong("qualcomm/Qwen3-4B-Instruct-2507", null)).toBe(false);
    expect(strong("qualcomm/Qwen3-1.7B", 32)).toBe(false);
    expect(strong("qualcomm/Qwen3-8B", 32)).toBe(false);
  });
  it("offers one model for everything unless the PC has little memory", () => {
    for (const ram of [null, 11.7, 15.7]) {
      expect(ids(modelPicks(pc(), "x64", ram))[0]).toBe(BIG);
      expect(ids(modelPicks(pc(), "x64", ram))).not.toContain(SMALL);
      expect(ids(modelPicks(pc(), "x64", ram))).not.toContain(TEXT);
    }
    expect(ids(modelPicks(pc(), "x64", 7.7))).toEqual(expect.arrayContaining([TEXT, SMALL]));
    expect(ids(modelPicks(pc(), "x64", 7.7))).not.toContain(BIG);
  });
  it("offers whoever has the smaller models the one for everything, never the reverse", () => {
    expect(ids(modelPicks(pc(SMALL, TEXT), "x64", 15.7))[0]).toBe(BIG);
    const offered = ids(modelPicks(pc(BIG), "x64", 7.7));
    expect(offered).not.toContain(SMALL);
    expect(offered).not.toContain(TEXT);
    expect(ids(modelPicks(pc(SMALL), "x64", 7.7))).not.toContain(BIG);
  });
  it("offers the strong model next to the one for everything", () => {
    const have = { ...pc(BIG), ggufs: [{ id: "local-gguf/Qwen3.5-4B-Q4_0", fileName: "", path: "", sizeGb: 3.3, vision: true }] };
    expect(modelPicks(have, "x64", 15.7).map((p) => p.kind)).toEqual(["tiny", "strong"]);
  });
});

const ko = beginnerText("ko");
const en = beginnerText("en");

/** Every text of a wording table, with the functions called on a sample. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value === "function") return [String(value("1"))];
  return Object.values(value as object).flatMap(texts);
}

describe("beginner wording", () => {
  it("has no Korean on the English screen except the name of the language row", () => {
    const { language, ...rest } = en;
    expect(language).toContain("언어");
    expect([...texts(rest), ...texts(chatText("beginner", "en"))].filter((s) => /[가-힣]/.test(s))).toEqual([]);
  });
  it("keeps the workbench in English in either language", () => {
    expect(chatText("expert", "ko")).toBe(chatText("expert", "en"));
    expect(chatText("beginner", "ko").send).toBe("보내기");
    expect(chatText("beginner", "en").send).toBe("Send");
  });
  it("names pages and buttons in the hints as they are labelled", () => {
    for (const [t, c] of [[ko, chatText("beginner", "ko")], [en, chatText("beginner", "en")]] as const) {
      expect(t.voiceReady).toContain(c.mic);
      expect(t.imageBlocked).toContain(t.textAndPhotos);
      expect(t.voiceNeeded).toContain(t.voice);
      expect(t.engineMissing).toContain(t.newChat);
      expect(t.onlyThought).toContain(t.think);
      for (const text of [t.deviceMemory, t.deviceFailed]) {
        expect(text).toContain(t.device);
        expect(text).toContain(t.devices.auto);
      }
    }
  });
  it("names the model in use", () => {
    expect(modelTitle([model], "ai-hub-models/Qwen3-4B")).toBe("Qwen3-4B");
    expect(modelTitle([], "unsloth/Some-Model")).toBe("Some-Model");
  });
  it("translates the labels the router writes", () => {
    const both = attachmentLabel({ images: 2, audio: { route: "native", seconds: 3.14 } })!;
    expect(attachmentLabelText(both, ko)).toBe("사진 2장 + 음성 3.1초");
    expect(attachmentLabelText(both, en)).toBe("2 photos + 3.1 s of audio");
    expect(attachmentLabelText(attachmentLabel({ images: 0, audio: { route: "stt", seconds: 12 } })!, ko)).toBe("음성 12초");
    expect(attachmentLabelText(attachmentLabel({ images: 1, audio: null })!, en)).toBe("1 photo");
  });
  it("says plainly when a model is too large, without the technical reason", () => {
    for (const t of [ko, en]) {
      expect(chatErrorText("OUT_OF_MEMORY: This model is too large.", t)).toBe(t.outOfMemory);
      expect(chatErrorText("RUNTIME_MISSING: llama-server.exe not found", t)).toBe(t.engineMissing);
      expect(chatErrorText("DEVICE_OUT_OF_MEMORY: x", t)).toBe(t.deviceMemory);
      expect(chatErrorText("DEVICE_UNAVAILABLE: x", t)).toBe(t.deviceFailed);
      expect(chatErrorText("DEVICE_FAILED: x", t)).toBe(t.deviceFailed);
      expect(chatErrorText("CONTEXT_FULL: 8025 tokens, limit 4096", t)).toBe(t.contextFull);
      expect(chatErrorText("NO_ANSWER: x", t)).toBe(t.onlyThought);
      expect(chatErrorText("odd failure", t)).toBe(t.answerFailed + "odd failure");
    }
  });
  it("keeps the cause of an unknown failure", () => {
    for (const t of [ko, en]) {
      expect(noticeText({ ok: false, text: "disk full" }, t)).toContain("disk full");
      expect(noticeText({ ok: true, code: "cancelled", text: "x: cancelled" }, t)).not.toContain("x:");
      expect(updateErrorText("odd failure", t)).toContain("odd failure");
      expect(updateErrorText("the file is not signed", t)).toBe(t.updateUnsigned);
      expect(updateErrorText("The GenieX installer ended without installing the new version.", t)).toBe(t.updateStopped);
    }
    expect(stageText("download", 40, ko)).toBe("내려받는 중 40%");
    expect(stageText("download", 40, en)).toBe("Downloading 40%");
    expect(stageText("something-new", null, ko)).toBe("진행 중");
  });
});
