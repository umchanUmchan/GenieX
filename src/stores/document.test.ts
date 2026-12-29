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

it("opens a chat whose saved sources cannot be read", async () => {
  fake.saved = [{ id: "1", role: "assistant", content: "답", sources: "{broken" } as MessageRow];
  await studio().openSession("old");
  expect(studio().turns[0]).toMatchObject({ content: "답", sources: undefined });
});
