import { beforeEach, expect, it, vi } from "vitest";
import { attachDocument } from "../lib/document";
import type { ChatRequestPayload, MessageRow, StreamChunk } from "../types/studio";

const fake = vi.hoisted(() => ({
  read: [] as ChatRequestPayload[],
  asked: [] as ChatRequestPayload[],
  saved: [] as MessageRow[],
  reply: "",
  /** Replies to hand out first, one a request. */
  next: [] as string[],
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
    onChunk({ token: fake.next.shift() ?? fake.reply, reasoning: "", done: true } as StreamChunk);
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
  Object.assign(fake, { read: [], asked: [], saved: [], next: [], reply: "38,500,000원입니다. [1]" });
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
  // Asked about the document, then about the picture by itself (declined too), and now.
  const asked = fake.asked[3];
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
  expect(JSON.stringify(fake.asked[4].history)).not.toContain("문서에 없습니다");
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

it("asks once about the picture when the document had no answer", async () => {
  const images = ["data:image/png;base64,AA"];
  studio().setDocument(doc);
  fake.reply = "고양이입니다.";
  await studio().sendPrompt("이 사진은?", { images });

  fake.next = ["문서에 없습니다.", "눈 위에 앉아 있습니다."];
  await studio().sendPrompt("지금 뭐 해?");
  const [, first, second] = fake.asked;
  expect(first.history[0].content).toContain("38,500,000");
  expect(second.prompt).toContain("지금 뭐 해?\n\n(앞의 사진을 보고 답하세요.");
  expect(second.history.find((m) => m.images)?.images).toEqual(images);
  expect(JSON.stringify(second)).not.toContain("38,500,000");
  const reply = studio().turns[3];
  expect(reply.content).toBe("눈 위에 앉아 있습니다.");
  expect(reply.sources).toMatchObject({ basis: "none", fromPicture: true, passages: [] });
  expect(reply.looking).toBeUndefined();
  expect(fake.saved[fake.saved.length - 1]).toMatchObject({ content: "눈 위에 앉아 있습니다.", sources: expect.stringContaining("fromPicture") });

  // Asked again, the look at the picture has some room for another reply.
  expect(second.temperature).toBe(0);
  fake.next = ["문서에 없습니다.", "눈을 뜨고 앞을 봅니다."];
  await studio().askAgain();
  expect(fake.asked[4].temperature).toBeGreaterThan(0);
  fake.asked.splice(3, 2);
  useStudioStore.setState((s) => ({ turns: s.turns.slice(0, 4) }));

  // The picture cannot tell either: "not in the document" stays.
  fake.next = ["문서에 없습니다.", "사진에서 알 수 없습니다."];
  await studio().sendPrompt("위약금은?");
  expect(fake.asked).toHaveLength(5);
  expect(studio().turns[5]).toMatchObject({ content: "문서에 없습니다.", sources: { basis: "missing" } });

  // Answered by the document, or with a reopened chat that has no picture any more: asked once.
  await studio().sendPrompt("계약 금액은?");
  expect(fake.asked).toHaveLength(6);
  const id = studio().activeSessionId!;
  studio().newSession();
  await studio().openSession(id);
  studio().setDocument(doc);
  fake.next = ["문서에 없습니다."];
  await studio().sendPrompt("무슨 색이야?");
  expect(fake.asked).toHaveLength(7);
});

it("asks Qwen3-VL about the document without the earlier picture, and still looks at it after", async () => {
  const images = ["data:image/png;base64,AA"];
  const askedAfterPicture = async (model: string) => {
    fake.asked = [];
    fake.read = [];
    useStudioStore.setState({ turns: [], activeSessionId: null, document: null, activeModelId: model, caps: { vision: true } as never });
    studio().setDocument(doc);
    fake.next = ["고양이입니다."];
    await studio().sendPrompt("이 사진은?", { images });
    fake.next = ["문서에 없습니다.", "갈색입니다."];
    await studio().sendPrompt("무슨 색이야?");
    return fake.asked.slice(1);
  };

  const [document, look] = await askedAfterPicture("ai-hub-models/Qwen3-VL-4B-Instruct");
  expect(document.history.some((m) => m.images)).toBe(false);
  // What was said about the picture stays in the chat.
  expect(document.history.map((m) => m.content)).toContain("고양이입니다.");
  expect(look.history.find((m) => m.images)?.images).toEqual(images);
  // What is read ahead for the next question about the document is the same.
  const ahead = fake.read[fake.read.length - 1].history;
  expect(ahead[0].content).toContain("38,500,000");
  expect(ahead.some((m) => m.images)).toBe(false);

  // It names what is in the picture first.
  const [, other] = await askedAfterPicture("local-gguf/unsloth__Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_0.gguf");
  expect(other.history.find((m) => m.images)?.images).toEqual(images);
});

it("has the document read again after Stop while it looked at the picture", async () => {
  useStudioStore.setState({ caps: { vision: true } as never });
  studio().setDocument(doc);
  fake.next = ["고양이입니다."];
  await studio().sendPrompt("이 사진은?", { images: ["data:image/png;base64,AA"] });
  fake.next = ["문서에 없습니다.", "갈색입니다."];
  const before = fake.read.length;
  const off = useStudioStore.subscribe((s) => {
    if (!s.turns[s.turns.length - 1]?.looking) return;
    off();
    void s.stopStreaming();
  });
  await studio().sendPrompt("무슨 색이야?");
  expect(studio().turns[3]).toMatchObject({ content: "문서에 없습니다.", sources: { basis: "missing" } });
  expect(fake.read).toHaveLength(before + 1);
  fake.next = ["38,500,000원입니다. [1]"];
  await studio().sendPrompt("금액은 얼마인가요?");
  expect(fake.asked[fake.asked.length - 1].history).toEqual(fake.read[before].history);
});

it("asks Qwen3-VL on Snapdragon first whether a question is about the picture, and then only that question", async () => {
  const images = ["data:image/png;base64,AA"];
  useStudioStore.setState({ target: "wos", activeModelId: "ai-hub-models/Qwen3-VL-4B-Instruct", caps: { vision: true } as never });
  studio().setDocument(doc);
  fake.next = ["펭귄입니다."];
  await studio().sendPrompt("이 동물은 뭐야?", { images });

  // About neither: the picture is not looked at, so nothing is made up from it.
  fake.next = ["문단에 답이 없음.", "other", "other"];
  await studio().sendPrompt("하자 보증 기간은?");
  expect(fake.asked).toHaveLength(4);
  for (const which of fake.asked.slice(2)) expect(which).toMatchObject({ history: [], images: [], temperature: 0, maxTokens: 8 });
  expect(fake.asked[2].prompt).toContain("The picture: 펭귄입니다.\nThe document: 계약서 (제3조 (금액))");
  expect(studio().turns[3]).toMatchObject({ content: "문단에 답이 없음.", sources: { basis: "missing" } });
  expect(studio().turns[3].looking).toBeUndefined();

  // The second way of asking is enough.
  fake.next = ["문단에 없습니다.", "other", "picture", "주황색입니다."];
  await studio().sendPrompt("부리는 무슨 색이야?");
  const look = fake.asked[7];
  expect(look.prompt).toBe("부리는 무슨 색이야?");
  expect(look.maxTokens).toBeUndefined();
  expect(look.history.filter((m) => m.role !== "system").map((m) => m.content)).toEqual(["이 동물은 뭐야?", "펭귄입니다."]);
  expect(look.history.find((m) => m.images)?.images).toEqual(images);
  expect(studio().turns[5]).toMatchObject({ content: "주황색입니다.", sources: { fromPicture: true } });
});
