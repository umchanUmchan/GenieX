import { describe, expect, it } from "vitest";
import type { ChatTurn } from "../types/studio";
import { chatHistory as history, MAX_HISTORY_MESSAGES, INSTRUCTION, textTokens } from "./chatHistory";

let n = 0;
const user = (content: string, images?: string[]): ChatTurn => ({ id: `t${n++}`, role: "user", content, images });
const ai = (content: string, error?: string): ChatTurn => ({ id: `t${n++}`, role: "assistant", content, error });
const chatHistory = (turns: ChatTurn[], hasImage: boolean, vision: boolean | null, prompt = "", nCtx = 4096) =>
  history(turns, hasImage, vision, prompt, nCtx);
/** The words that Qwen3.5 4B gets ahead of a chat. */
const ahead = (turns: ChatTurn[], prompt: string, hasImage = false, model = "local-gguf/Qwen3.5-4B-Q4_0") =>
  history(turns, hasImage, true, prompt, 4096, model)[0];
const IMG = "data:image/jpeg;base64,AAAA";
const IMG2 = "data:image/jpeg;base64,BBBB";

describe("chat history", () => {
  it("replays a text chat, without failed or empty replies and within the limit", () => {
    const chat = Array.from({ length: 20 }, (_, i) => (i % 2 ? ai(`a${i}`) : user(`u${i}`)));
    expect(chatHistory(chat, false, false).map((m) => m.content)).toEqual(chat.slice(-MAX_HISTORY_MESSAGES).map((t) => t.content));
    expect(chatHistory([user("a"), ai("", undefined), ai("half", "lost")], false, null)).toEqual([{ role: "user", content: "a" }]);
  });

  it("starts a text chat with the instruction only for a model that takes pictures", () => {
    expect(chatHistory([], false, true)).toEqual([INSTRUCTION]);
    expect(chatHistory([user("a")], false, true)).toEqual([INSTRUCTION, { role: "user", content: "a" }]);
    expect(chatHistory([], false, false)).toEqual([]);
    expect(chatHistory([], false, null)).toEqual([]);
  });

  it("gives a new picture a fresh context", () => {
    expect(chatHistory([user("who are you"), ai("I am a language model")], true, true)).toEqual([INSTRUCTION]);
  });

  it("sends the latest picture again with a follow-up, and nothing from before it", () => {
    const chat = [user("hi"), ai("hello"), user("old", [IMG]), ai("a cat"), user("new", [IMG2]), ai("a dog")];
    expect(chatHistory(chat, false, null)).toEqual([
      INSTRUCTION,
      { role: "user", content: "new", images: [IMG2] },
      { role: "assistant", content: "a dog" },
    ]);
  });

  it("keeps the picture when the chat after it grows past the limit", () => {
    const later = Array.from({ length: 30 }, (_, i) => (i % 2 ? ai(`a${i}`) : user(`u${i}`)));
    const h = chatHistory([user("look", [IMG]), ai("a cat"), ...later], false, true);
    expect(h).toHaveLength(MAX_HISTORY_MESSAGES + 1);
    expect(h[1].images).toEqual([IMG]);
    expect(h[h.length - 1].content).toBe("a29");
  });

  it("sends no picture to a text-only model", () => {
    const h = chatHistory([user("hi"), ai("hello"), user("look", [IMG]), ai("a cat")], false, false);
    expect(h).toHaveLength(4);
    expect(h.some((m) => m.images || m.role === "system")).toBe(false);
  });
});

describe("a chat longer than the context", () => {
  const LONG = "바다를 지키는 방법을 자세히 설명합니다. ".repeat(50);
  const size = (h: { content: string }[]) => h.reduce((n, m) => n + textTokens(m.content), 0);

  it("counts at least the tokens the Qwen3 tokenizer made of the same text", () => {
    expect(textTokens("바다는 지구 표면의 약 70퍼센트를 덮고 있으며 수많은 생물이 살아가는 터전이다. ".repeat(20))).toBeGreaterThanOrEqual(681);
    expect(textTokens("20261228 1047 3.14159 99871, ".repeat(40))).toBeGreaterThan(1160 / 2);
  });

  it("drops the oldest exchanges, leaves half of the context free and starts with a question", () => {
    const chat = Array.from({ length: 12 }, (_, i) => (i % 2 ? ai(`${i} ${LONG}`) : user(`u${i}`)));
    const h = chatHistory(chat, false, false, "다음 질문");
    expect(h.length).toBeGreaterThanOrEqual(2);
    expect(h.length).toBeLessThan(12);
    expect(h[0].role).toBe("user");
    expect(h[h.length - 1].content).toBe(chat[11].content);
    expect(size(h)).toBeLessThanOrEqual(2048);
    expect(chatHistory(chat, false, false, "다음 질문", 8192).length).toBeGreaterThan(h.length);
  });

  it("makes room for a long new message", () => {
    const chat = [user("a"), ai(LONG), user("b"), ai("short")];
    expect(chatHistory(chat, false, false, "c")).toHaveLength(4);
    expect(chatHistory(chat, false, false, LONG.repeat(2)).map((m) => m.content)).toEqual(["b", "short"]);
    expect(chatHistory(chat, false, false, LONG.repeat(5))).toEqual([]);
  });

  it("keeps the question and the end of a last reply that filled the context", () => {
    const h = chatHistory([user("old"), ai("old reply"), user("write"), ai(`${LONG.repeat(6)}\u{1F600}the end`)], false, false, "go on");
    expect(h.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(h[0].content).toBe("write");
    expect(h[1].content.endsWith("\u{1F600}the end")).toBe(true);
    expect(size(h)).toBeLessThanOrEqual(3072);
  });

  it("does not send again a message that was too long to be read", () => {
    const chat = [user("a"), ai("b"), user(LONG.repeat(20)), ai("", "CONTEXT_FULL: too long")];
    expect(chatHistory(chat, false, false, "c").map((m) => m.content)).toEqual(["a", "b"]);
  });

  it("keeps the picture when the chat after it is too long", () => {
    const h = chatHistory([user("look", [IMG]), ai("a cat"), user("u1"), ai(LONG.repeat(2)), user("u2"), ai("short")], false, true, "c");
    expect(h.map((m) => m.content)).toEqual([INSTRUCTION.content, "look", "a cat", "u2", "short"]);
    expect(h[1].images).toEqual([IMG]);
  });

  it("goes on after a reply to a picture that filled the context", () => {
    const chat = [user("look", [IMG]), ai(`${LONG.repeat(6)}\u{1F600}the end`)];
    const withPicture = (h: { content: string }[]) => size(h.slice(1)) + 1000;

    const next = chatHistory(chat, false, true, "go on");
    expect(next.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
    expect(next[1].images).toEqual([IMG]);
    expect(next[2].content.endsWith("\u{1F600}the end")).toBe(true);
    expect(withPicture(next)).toBeLessThanOrEqual(3072);

    // The newest exchange is kept as well, also when it is long itself.
    for (const reply of ["short", LONG.repeat(6)]) {
      const h = chatHistory([...chat, user("u1"), ai(reply)], false, true, "c");
      expect(h.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant"]);
      expect(h[3].content).toBe("u1");
      expect(withPicture(h)).toBeLessThanOrEqual(3072);
    }
  });

  it("keeps the picture and a piece of its reply when the new message is long", () => {
    const h = chatHistory([user("look", [IMG]), ai(LONG.repeat(6))], false, true, LONG.repeat(3));
    expect(h[1].images).toEqual([IMG]);
    expect(h[2].content.length).toBeGreaterThan(0);
    expect(h[2].content.length).toBeLessThan(LONG.length);
  });

  it("tells Qwen3.5 4B to say what it does not know, in the language of the chat", () => {
    expect(ahead([], "세종대왕은 누구야?").content).toContain("모른다고 먼저 말하세요");
    expect(ahead([], "Who was Max Planck?").content).toContain("you do not know it");
    // The same words for the whole chat, or the engine would read all of it again.
    expect(ahead([user("안녕"), ai("안녕하세요")], "ok")).toEqual(ahead([], "안녕"));
    // A chat with a picture and other models are as they were measured.
    expect(ahead([], "이게 뭐야?", true)).toEqual(INSTRUCTION);
    expect(ahead([user("이게 뭐야?", [IMG]), ai("고양이")], "색은?")).toEqual(INSTRUCTION);
    expect(ahead([], "안녕", false, "qualcomm/Qwen3-VL-4B-Instruct")).toEqual(INSTRUCTION);
  });
});
