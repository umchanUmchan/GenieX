import { describe, expect, it } from "vitest";
import type { ChatTurn } from "../types/studio";
import { chatHistory, MAX_HISTORY_MESSAGES, INSTRUCTION } from "./chatHistory";

let n = 0;
const user = (content: string, images?: string[]): ChatTurn => ({ id: `t${n++}`, role: "user", content, images });
const ai = (content: string, error?: string): ChatTurn => ({ id: `t${n++}`, role: "assistant", content, error });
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
