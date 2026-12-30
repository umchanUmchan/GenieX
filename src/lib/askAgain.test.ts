import { describe, expect, it } from "vitest";
import catalog from "../../src-tauri/models.catalog.json";
import type { CatalogEntry, ChatTurn, ModelCatalogEntry, StoreSnapshot } from "../types/studio";
import { biggerModel, lastQuestion, withoutDocument } from "./askAgain";
import { chatHistory } from "./chatHistory";
import { lastReply, questionOf, turnViews, withoutReplaced } from "./replies";

let id = 0;
const user = (content: string, patch: Partial<ChatTurn> = {}): ChatTurn => ({ id: `t${++id}`, role: "user", content, ...patch });
const reply = (content: string, error?: string): ChatTurn => ({ id: `t${++id}`, role: "assistant", content, error });

describe("several replies to one question", () => {
  it("counts the newest one that worked and folds the ones before it", () => {
    const turns = [user("a"), reply("1"), user("b"), reply("2"), reply("3"), reply("4")];
    expect(turnViews(turns, false)).toEqual(["shown", "shown", "shown", "folded", "folded", "shown"]);
    expect(withoutReplaced(turns).map((t) => t.content)).toEqual(["a", "1", "b", "4"]);
    expect(lastReply(turns, false)?.content).toBe("4");
    expect(questionOf(turns, 5)?.content).toBe("b");
    expect(chatHistory(turns, false, false, "c", 4096).map((m) => m.content)).toEqual(["a", "1", "b", "4"]);
  });

  it("goes back to the earlier reply when the new one failed or was stopped at once", () => {
    const failed = [user("a"), reply("1"), reply("", "OUT_OF_MEMORY: x")];
    expect(turnViews(failed, false)).toEqual(["shown", "shown", "shown"]);
    expect(lastReply(failed, false)?.content).toBe("1");
    const half = [user("a"), reply("1"), reply("ha", "connection lost")];
    expect(turnViews(half, false)).toEqual(["shown", "shown", "shown"]);
    expect(withoutReplaced(half).map((t) => t.content)).toEqual(["a", "1"]);
    expect(turnViews([user("a"), reply("1"), reply("")], false)).toEqual(["shown", "shown", "hidden"]);
  });

  it("clears failed tries away once one works", () => {
    const turns = [user("a"), reply("", "x"), reply(""), reply("1")];
    expect(turnViews(turns, false)).toEqual(["shown", "hidden", "hidden", "shown"]);
  });

  it("folds the earlier reply while the new one is still empty", () => {
    const turns = [user("a"), reply("1"), reply("")];
    expect(turnViews(turns, true)).toEqual(["shown", "folded", "shown"]);
    expect(lastReply(turns, true)).toBe(turns[2]);
  });

  it("has no reply to show for a chat that is empty or ends in a question", () => {
    expect(lastReply([], false)).toBeUndefined();
    expect(lastReply([user("a")], false)).toBeUndefined();
  });
});

describe("the last question", () => {
  it("names the document, with its path when a reply knows it", () => {
    const sources = { name: "계약서.pdf", path: "C:\\계약서.pdf", basis: "cited" as const, passages: [] };
    const turns = [user("금액은?", { attachmentLabel: "DOC 계약서.pdf" }), { ...reply("1"), sources }];
    expect(lastQuestion(turns)).toMatchObject({ at: 0, document: { name: "계약서.pdf", path: "C:\\계약서.pdf" }, images: [], lost: null });
    expect(lastQuestion([user("금액은?", { attachmentLabel: "DOC 계약서.pdf" }), reply("1")])?.document).toEqual({ name: "계약서.pdf" });
  });

  it("takes the document off the last question only, and then finds the picture before it", () => {
    const turns = [
      user("이 사진은?", { attachmentLabel: "IMAGE x1", images: ["data:p"] }),
      reply("고래"),
      user("금액은?", { attachmentLabel: "DOC 계약서.pdf" }),
      reply("1"),
      user("어디에서 살아?", { attachmentLabel: "DOC 계약서.pdf" }),
      reply("문서에 없습니다."),
    ];
    const plain = withoutDocument(turns);
    expect(plain.map((t) => t.attachmentLabel)).toEqual(["IMAGE x1", undefined, "DOC 계약서.pdf", undefined, undefined, undefined]);
    expect(lastQuestion(plain)).toMatchObject({ document: null, images: ["data:p"], lost: null });
    // A saved chat does not keep the picture.
    const saved = plain.map((t) => ({ ...t, images: undefined }));
    expect(lastQuestion(saved)?.lost).toBe("image");
  });

  it("tells what to check once the model has read all of the document", () => {
    const passages = [{ head: "제3조", text: "30%", page: null, n: 1 }];
    const chat = (sources: object) => [
      user("금액은?", { attachmentLabel: "DOC 계약서.pdf" }),
      { ...reply("1"), sources: { name: "계약서.pdf", basis: "cited" as const, passages, ...sources } },
    ];
    expect(lastQuestion(chat({}))?.check).toBeNull();
    expect(lastQuestion(chat({ readAll: true, path: "C:\\계약서.pdf" }))?.check).toEqual({ path: "C:\\계약서.pdf", passages: true });
    // A file that was dropped into the window has no path.
    expect(lastQuestion(chat({ readAll: true }))?.check).toEqual({ passages: true });
    expect(lastQuestion(chat({ readAll: true, basis: "missing" }))?.check).toEqual({ passages: false });
    // The reply to the repeated question did not come.
    expect(lastQuestion([...chat({ readAll: true }), reply("")])?.check).toBeNull();
  });

  it("takes the picture a follow-up question is about", () => {
    const photo = { attachmentLabel: "IMAGE x1", images: ["data:1"] };
    expect(lastQuestion([user("이건?", photo), reply("1"), user("왼쪽은?"), reply("2")])).toMatchObject({ at: 2, images: ["data:1"], lost: null });
    // A chat that was opened again has the label only.
    const saved = { attachmentLabel: "IMAGE x1" };
    expect(lastQuestion([user("이건?", saved), reply("1"), user("왼쪽은?"), reply("2")])).toMatchObject({ images: [], lost: "image" });
    expect(lastQuestion([user("이건?", saved), reply("1"), user("금액은?", { attachmentLabel: "DOC a.pdf" })])?.lost).toBeNull();
    // A text model was not shown the picture in the first place.
    expect(lastQuestion([user("이건?", saved), reply("1"), user("왼쪽은?"), reply("2")], true)?.lost).toBeNull();
    expect(lastQuestion([user("이건?", saved), reply("1")], true)?.lost).toBe("image");
  });

  it("misses a recording only when the model heard it itself", () => {
    expect(lastQuestion([user("듣고 답해 줘", { attachmentLabel: "AUDIO 3.1 s (native)" })])?.lost).toBe("audio");
    expect(lastQuestion([user("듣고 답해 줘", { attachmentLabel: "AUDIO 3.1 s (native)", audios: ["data:1"] })])?.lost).toBeNull();
    expect(lastQuestion([user("글로 바꾼 말", { attachmentLabel: "AUDIO 3.1 s (whisper.cpp STT)" })])?.lost).toBeNull();
  });
});

describe("a larger model", () => {
  const gguf = (name: string, gb: number, vision = false) =>
    ({ id: `local-gguf/${name}`, displayName: name, category: "local", capabilities: vision ? ["GGUF", "Text", "Vision"] : ["GGUF", "Text"], estRamGb: gb }) as ModelCatalogEntry;
  const m4 = gguf("Qwen3-4B-Q4_0", 2.4);
  const m8 = gguf("Qwen3-8B-Q4_0", 4.8);
  const m14 = gguf("Qwen3-14B-Q4_0", 8.5);
  const coder = gguf("Qwen2.5-Coder-7B-Q4_0", 4.4);
  const vl2 = gguf("Qwen3-VL-2B-Instruct-Q4_0", 1.5, true);
  const vl4 = gguf("Qwen3-VL-4B-Instruct-Q4_0", 2.9, true);
  const snapshot = (models: ModelCatalogEntry[]): StoreSnapshot => ({
    catalog: { schema: 1, entries: catalog.entries as unknown as CatalogEntry[] },
    platform: "x64",
    modelsDir: "",
    ggufs: models.map((m) => ({ id: m.id, fileName: "", path: "", sizeGb: m.estRamGb, vision: false })),
    geniexFound: false,
    geniexModels: null,
    geniexError: null,
  });
  const find = (models: ModelCatalogEntry[], active: ModelCatalogEntry, patch = {}) =>
    biggerModel({ models, activeModelId: active.id, target: "x64", ramGb: 31.7, snapshot: snapshot(models), vision: false, document: false, ...patch });

  it("is the next step up of those on this PC", () => {
    expect(find([m4, m14, coder, m8], m4)).toEqual({ kind: "ready", model: m8 });
    expect(find([m4, m14, m8], m8)).toEqual({ kind: "ready", model: m14 });
    // The same model in a larger file is no step up.
    expect(find([m4, gguf("Qwen3-4B-Q8_0", 4.3)], m4).kind).toBe("get");
  });

  it("can see when the question is about a picture", () => {
    expect(find([vl2, m8, vl4], vl2, { vision: true })).toEqual({ kind: "ready", model: vl4 });
    expect(find([vl2, m8], vl2, { vision: true }).kind).not.toBe("ready");
  });

  it("is no small photo model when the question has no picture", () => {
    const m06 = gguf("Qwen3-0.6B-Q4_0", 0.4);
    expect(find([m06, vl2, m4], m06)).toEqual({ kind: "ready", model: m4 });
    expect(find([m06, vl2], m06)).toEqual({ kind: "get", name: "Qwen3.5 4B" });
    expect(find([m06, vl4], m06)).toEqual({ kind: "ready", model: vl4 });
  });

  it("fits in the memory of this PC", () => {
    expect(find([m4, m8], m4, { ramGb: 7.7 })).toEqual({ kind: "none" });
    expect(find([m4, m8, m14], m8, { ramGb: 11.7 })).toEqual({ kind: "none" });
  });

  it("is only named when it is not on this PC", () => {
    expect(find([m4], m4)).toEqual({ kind: "get", name: "Qwen3 8B" });
    const m06 = gguf("Qwen3-0.6B-Q4_0", 0.4);
    expect(find([m06], m06)).toEqual({ kind: "get", name: "Qwen3.5 4B" });
    expect(find([m06], m06, { ramGb: 7.7 })).toEqual({ kind: "get", name: "Qwen3 4B" });
    expect(find([m4], m4, { snapshot: null })).toEqual({ kind: "checking" });
    expect(find([m4, m8], m8)).toEqual({ kind: "none" });
    expect(find([m4, m8], m4, { target: "remote" })).toEqual({ kind: "none" });
  });

  it("is of the same series when the question is about a document", () => {
    const gemma = gguf("Gemma-4-E4B-it", 9.7);
    const doc = { document: true };
    expect(find([m4, gemma], m4)).toEqual({ kind: "ready", model: gemma });
    expect(find([m4, gemma, m14], m4, doc)).toEqual({ kind: "ready", model: m14 });
    expect(find([m4, gemma], m4, doc)).toEqual({ kind: "get", name: "Qwen3 8B" });
    expect(find([m4, m8, gemma], m8, doc)).toEqual({ kind: "unlike" });
    expect(find([m4, m8], m8, doc)).toEqual({ kind: "none" });
    expect(find([vl2, m4], vl2, doc)).toEqual({ kind: "ready", model: m4 });
    // Qwen3.5 4B was tried with documents and did well, whatever was used before.
    const q35 = gguf("Qwen3.5-4B-Q4_0", 3.3, true);
    const m06 = gguf("Qwen3-0.6B-Q4_0", 0.4);
    expect(find([m06, q35], m06, doc)).toEqual({ kind: "ready", model: q35 });
    expect(find([m06], m06, doc)).toEqual({ kind: "get", name: "Qwen3.5 4B" });
    expect(find([q35, m8], q35, doc)).toEqual({ kind: "unlike" });
    // A name without a size does not tell its series.
    expect(find([gguf("my-model", 2.4), m8], gguf("my-model", 2.4), doc)).toEqual({ kind: "unlike" });
  });

  it("goes by the file size when the name says nothing", () => {
    const mine = gguf("my-model", 2.4);
    expect(find([mine, m4, m8], mine)).toEqual({ kind: "ready", model: m8 });
  });
});
