import { beforeEach, expect, it, vi } from "vitest";
import { attachDocument } from "../lib/document";
import type { ChatRequestPayload, MessageRow, StreamChunk } from "../types/studio";

const fake = vi.hoisted(() => ({
  read: [] as ChatRequestPayload[],
  asked: [] as ChatRequestPayload[],
  saved: [] as MessageRow[],
  reply: "",
}));

vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  dbCreateSession: async () => {},
  dbSaveMessage: async (m: MessageRow) => void fake.saved.push(m),
  dbLoadMessages: async () => fake.saved,
  dbListSessions: async () => [],
  readAhead: async (_target: string, request: ChatRequestPayload) => void fake.read.push(request),
  streamChat: async (_target: string, request: ChatRequestPayload, onChunk: (c: StreamChunk) => void) => {
    fake.asked.push(request);
    onChunk({ token: fake.reply, reasoning: "", done: true } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const studio = () => useStudioStore.getState();
const doc = attachDocument("계약서.hwpx", {
  pages: 3,
  chars: 60,
  hiddenChars: 0,
  incomplete: false,
  unreadPages: [],
  blocks: [
    { kind: "text", text: "계약서", page: 1 },
    { kind: "heading", text: "제3조 (금액)", page: 1 },
    { kind: "text", text: "계약 금액은 38,500,000원으로 한다.", page: 1 },
  ],
});

beforeEach(() => {
  Object.assign(fake, { read: [], asked: [], saved: [], reply: "38,500,000원입니다. [1]" });
  useStudioStore.setState({
    turns: [],
    activeSessionId: null,
    document: null,
    powerMode: "balanced",
    backendMode: "live",
    target: "x64",
    language: "ko",
    enableThink: true,
    temperature: 0.8,
  });
});

it("asks about the document, and keeps the sources with the reply", async () => {
  studio().setDocument(doc);
  await studio().sendPrompt("금액은 얼마인가요?");

  const [asked] = fake.asked;
  expect(asked).toMatchObject({ temperature: 0, enableThink: false });
  expect(asked.history[0]).toMatchObject({ role: "system", content: expect.stringContaining("38,500,000원") });
  // Read while the question was typed, and again as the start of the next one.
  expect(fake.read[0].history).toEqual(asked.history);
  await studio().sendPrompt("누가 내나요?");
  expect(fake.asked[1].history).toEqual(fake.read[1].history);

  const [user, reply] = studio().turns;
  expect(user).toMatchObject({ content: "금액은 얼마인가요?", attachmentLabel: "DOC 계약서.hwpx" });
  expect(reply.sources).toMatchObject({ basis: "cited", passages: [{ head: "제3조 (금액)", n: 1 }] });

  const id = studio().activeSessionId!;
  studio().newSession();
  expect(studio().document).toBeNull();
  await studio().openSession(id);
  expect(studio().turns[1].sources).toEqual(reply.sources);
});

it("shows and saves the passage when the reply is only its number", async () => {
  studio().setDocument(doc);
  fake.reply = "[1]";
  await studio().sendPrompt("금액은?");
  expect(studio().turns[1].content).toContain("> 계약 금액은 38,500,000원으로 한다.");
  expect(fake.saved[fake.saved.length - 1].content).toContain("38,500,000원");
});

it("leaves the document out of a question about a picture, and out of the next chat", async () => {
  studio().setDocument(doc);
  await studio().sendPrompt("이 사진은?", { images: ["data:image/png;base64,AA"] });
  expect(JSON.stringify(fake.asked[0])).not.toContain("38,500,000");
  expect(studio().turns[1].sources).toBeUndefined();
  await studio().openSession("another");
  expect(studio().document).toBeNull();
});

it("asks about the document again with some room for another answer, and in the same words", async () => {
  studio().setDocument(doc);
  await studio().sendPrompt("금액은 얼마인가요?");
  fake.reply = "계약 금액은 38,500,000원입니다. [1]";
  await studio().askAgain();
  const [first, again] = fake.asked;
  expect(again).toEqual({ ...first, temperature: expect.any(Number) });
  expect(again.temperature).toBeGreaterThan(0);
  expect(studio().turns.map((t) => t.content)).toEqual(["금액은 얼마인가요?", "38,500,000원입니다. [1]", "계약 금액은 38,500,000원입니다. [1]"]);
  expect(studio().turns[2].sources?.basis).toBe("cited");
  // The next question goes on from the new reply alone.
  await studio().sendPrompt("누가 내나요?");
  expect(fake.asked[2].history.map((m) => m.content).slice(1)).toEqual(["금액은 얼마인가요?", "계약 금액은 38,500,000원입니다."]);
});

it("asks again only with the document the question was about", async () => {
  await studio().sendPrompt("오늘 뭐 먹지?");
  studio().setDocument(doc);
  await studio().askAgain();
  expect(JSON.stringify(fake.asked[1])).not.toContain("38,500,000");
  expect(studio().turns[2].sources).toBeUndefined();

  await studio().sendPrompt("금액은?");
  studio().setDocument({ ...doc, name: "다른 문서.pdf" });
  await studio().askAgain();
  expect(fake.asked).toHaveLength(3);
});

it("asks the same question without the document, looking at the picture before it", async () => {
  const images = ["data:image/png;base64,AA"];
  studio().setDocument(doc);
  fake.reply = "고래입니다.";
  await studio().sendPrompt("이 사진은?", { images, attachmentLabel: "IMAGE x1" });
  fake.reply = "문서에 없습니다.";
  await studio().sendPrompt("이 동물은 어디에서 살아?");
  expect(studio().turns[3].sources?.basis).toBe("missing");

  fake.reply = "바다에서 삽니다.";
  await studio().askAgain(undefined, "nothing");
  const asked = fake.asked[2];
  expect(asked.prompt).toBe("이 동물은 어디에서 살아?");
  expect(asked.history.find((m) => m.images)?.images).toEqual(images);
  expect(JSON.stringify(asked)).not.toContain("38,500,000");
  expect(studio().document).toBeNull();
  // The same question with a new reply, saved as one that is not about a document.
  expect(studio().turns).toHaveLength(5);
  expect(studio().turns[2].attachmentLabel).toBeUndefined();
  expect(studio().turns[4].sources).toBeUndefined();
  // The next question goes on from the new reply, not from "not in the document".
  await studio().sendPrompt("무엇을 먹어?");
  expect(JSON.stringify(fake.asked[3].history)).not.toContain("문서에 없습니다");
  const saved = fake.saved.filter((m) => m.id === studio().turns[2].id);
  expect(saved.map((m) => m.attachmentLabel)).toEqual(["DOC 계약서.hwpx", null]);
});

it("sends the picture again, and nothing said after the question", async () => {
  const images = ["data:image/png;base64,AA"];
  await studio().sendPrompt("안녕");
  await studio().sendPrompt("이 사진은?", { images, attachmentLabel: "IMAGE x1" });
  await studio().askAgain();
  expect(fake.asked[2]).toEqual({ ...fake.asked[1], temperature: 0.8 });
  expect(fake.asked[2].images).toEqual(images);
});

it("opens a chat whose saved sources cannot be read", async () => {
  fake.saved = [{ id: "1", role: "assistant", content: "답", sources: "{broken" } as MessageRow];
  await studio().openSession("old");
  expect(studio().turns[0]).toMatchObject({ content: "답", sources: undefined });
});

it("does not give the document as the source of what was seen in a picture", async () => {
  studio().setDocument(doc);
  fake.reply = "고양이입니다.";
  await studio().sendPrompt("이 사진은?", { images: ["data:image/png;base64,AA"] });
  fake.reply = "집에서 삽니다. [1]";
  await studio().sendPrompt("이 동물은 어디에서 살아?");
  expect(studio().turns[3].sources).toMatchObject({ name: "계약서.hwpx", basis: "none", passages: [] });
  // A question about the document still shows where the answer is.
  fake.reply = "38,500,000원입니다. [1]";
  await studio().sendPrompt("계약 금액은?");
  expect(studio().turns[5].sources).toMatchObject({ basis: "cited", passages: [{ head: "제3조 (금액)" }] });
  // A saved chat keeps only the label of the picture.
  const id = studio().activeSessionId!;
  studio().newSession();
  await studio().openSession(id);
  expect(studio().turns[3].sources?.basis).toBe("none");
  studio().setDocument(doc);
  fake.reply = "집에서 삽니다. [1]";
  await studio().sendPrompt("어디에서 살아?");
  expect(studio().turns[7].sources?.basis).toBe("none");
});
