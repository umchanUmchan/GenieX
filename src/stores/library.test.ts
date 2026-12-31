import { beforeEach, expect, it, vi } from "vitest";
import { attachDocument } from "../lib/document";
import type { ChatRequestPayload, LibraryFound, LibraryStatus, MessageRow, StreamChunk } from "../types/studio";

const fake = vi.hoisted(() => ({
  asked: [] as ChatRequestPayload[],
  searched: [] as { question: string; words: string; before: string; path: string | null; limit: number }[],
  saved: [] as MessageRow[],
  found: { hits: [], byMeaning: true } as LibraryFound,
  reply: "",
  /** Replies to give before that one. */
  first: [] as string[],
  /** Runs while the documents are searched. */
  during: async () => {},
}));

vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  dbCreateSession: async () => {},
  dbSaveMessage: async (m: MessageRow) => {
    fake.saved = [...fake.saved.filter((x) => x.id !== m.id), m];
  },
  dbLoadMessages: async () => fake.saved,
  dbListSessions: async () => [],
  readAhead: async () => {},
  librarySearch: async (query: (typeof fake.searched)[0]) => {
    fake.searched.push(query);
    await fake.during();
    return fake.found;
  },
  streamChat: async (_target: string, request: ChatRequestPayload, onChunk: (c: StreamChunk) => void) => {
    fake.asked.push(request);
    onChunk({ token: fake.first.shift() ?? fake.reply, reasoning: "", done: true } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const { useLibraryStore } = await import("./useLibraryStore");
const studio = () => useStudioStore.getState();
const file = { id: 1, name: "안내서.docx", path: "C:\\업무\\안내서.docx", place: "업무", modified: 0 };
const hit = { head: "보안", text: "잃어버리면 24시간 이내에 알린다.", page: null, seq: 0, title: "직원 안내서", file, closeness: 0.6 };
const folder = { id: 1, path: "C:\\업무", name: "업무", paused: false, missing: false, total: 414, read: 414, failed: 2, understood: 412 };

beforeEach(() => {
  Object.assign(fake, { asked: [], first: [], searched: [], saved: [], reply: "24시간 이내입니다. [1]", found: { hits: [hit], byMeaning: true }, during: async () => {} });
  useLibraryStore.setState({ status: { folders: [folder] } as unknown as LibraryStatus });
  useStudioStore.setState({ turns: [], activeSessionId: null, document: null, library: true, backendMode: "live", target: "x64", contextLength: 4096 });
});

it("searches first, then asks the model with what was found", async () => {
  await studio().sendPrompt("노트북을 잃어버리면?");
  expect(fake.searched[0]).toMatchObject({ question: "노트북을 잃어버리면?", before: "", path: null, limit: 8 });
  expect(fake.asked[0]).toMatchObject({ temperature: 0, enableThink: false });
  expect(fake.asked[0].prompt).toContain("문서: 직원 안내서 › 보안");
  const [user, reply] = studio().turns;
  expect(user.attachmentLabel).toBe("DOCS 412");
  expect(reply.sources).toMatchObject({ basis: "cited", passages: [{ file }] });
  await studio().sendPrompt("누구에게?");
  expect(fake.searched[1].before).toContain("노트북");
  // The numbers of the reply before mean other passages now.
  expect(fake.asked[1].history.map((m) => m.content).join()).not.toContain("[1]");

  const id = studio().activeSessionId!;
  studio().newSession();
  expect(studio().library).toBe(false);
  await studio().openSession(id);
  expect(studio().library).toBe(true);
});

it("lets Qwen3-VL on Snapdragon first pick the passage", async () => {
  useStudioStore.setState({ target: "wos", activeModelId: "qualcomm/Qwen3-VL-4B-Instruct" });
  const lease = { ...hit, text: "월세는 65만 원이다.", title: "계약서", file: { ...file, name: "계약서.docx", path: "C:\\업무\\계약서.docx" } };
  fake.found = { hits: [lease, hit], byMeaning: true };
  Object.assign(fake, { first: ["2"], reply: "24시간 이내입니다." });
  await studio().sendPrompt("노트북을 잃어버리면?");
  expect(fake.asked).toHaveLength(2);
  expect(fake.asked[0]).toMatchObject({ temperature: 0, maxTokens: 6 });
  expect(fake.asked[1].prompt).not.toContain("월세");
  expect(studio().turns[1]).toMatchObject({ content: "24시간 이내입니다. [1]", sources: { basis: "cited", passages: [{ n: 1, file }] } });

  // None of them: the reply is known, and the closest passages are shown.
  fake.first = ["0"];
  await studio().sendPrompt("회사 주차비는 얼마인가요?");
  expect(fake.asked).toHaveLength(3);
  expect(studio().turns[3]).toMatchObject({ content: "문서에 없습니다.", sources: { basis: "missing" } });
  expect(studio().turns[3].sources?.passages).toHaveLength(2);
  expect(studio().isStreaming).toBe(false);
});

it("does not ask the model when nothing was found", async () => {
  fake.found = { hits: [], byMeaning: false };
  await studio().sendPrompt("주차비는?");
  expect(fake.asked).toEqual([]);
  expect(studio().turns[1]).toMatchObject({ content: "문서에 없습니다.", sources: { basis: "missing", passages: [] } });
  expect(studio().isStreaming).toBe(false);
});

it("says so when the search fails, and does not make up a reply", async () => {
  fake.during = () => Promise.reject("search index: locked");
  await studio().sendPrompt("주차비는?");
  expect(fake.asked).toEqual([]);
  expect(studio().turns[1].error).toContain("locked");
});

it("can be stopped while it searches", async () => {
  fake.during = () => studio().stopStreaming();
  await studio().sendPrompt("주차비는?");
  expect(fake.asked).toEqual([]);
  expect(studio().isStreaming).toBe(false);
});

it("looks at more when it is asked again, and at nothing without the documents", async () => {
  await studio().sendPrompt("노트북을 잃어버리면?");
  studio().setLibrary(false);
  await studio().askAgain();
  expect(fake.searched[1].limit).toBe(16);
  expect(studio().library).toBe(true);
  await studio().askAgain(undefined, "nothing");
  expect(fake.searched).toHaveLength(2);
  expect(studio().turns[0].attachmentLabel).toBeUndefined();
  expect(JSON.stringify(fake.asked[2])).not.toContain("24시간");
});

it("asks the last question about one of the documents only", async () => {
  await studio().sendPrompt("노트북을 잃어버리면?");
  const text = (t: string) => ({ kind: "text" as const, text: t, page: null });
  const long = Array.from({ length: 60 }, (_, i) => text(`${i}번 문단. ${"다른 내용입니다. ".repeat(30)}`));
  const doc = attachDocument(file.name, {
    blocks: [text("직원 안내서"), ...long, text("잃어버리면 24시간 이내에 알린다.".padEnd(340, "."))],
    pages: null, chars: 40000, hiddenChars: 0, incomplete: false, unreadPages: [],
  }, file.path);
  const seq = doc.passages.length - 1;
  // Found by its meaning: it has no word of the question.
  fake.found = { hits: [{ ...hit, ...doc.passages[seq], seq }], byMeaning: true };
  studio().setDocument(doc);
  expect(studio().library).toBe(false);
  await studio().askAgain(undefined, "document");
  expect(fake.searched[1]).toMatchObject({ path: file.path, limit: 8 });
  expect(fake.asked[1]).toMatchObject({ temperature: 0 });
  expect(fake.asked[1].prompt).toContain("24시간");
  expect(studio().turns.map((t) => t.attachmentLabel)).toEqual(["DOC 안내서.docx", undefined, undefined]);
});

it("leaves the documents out of a question about a picture", async () => {
  await studio().sendPrompt("이 사진은?", { images: ["data:image/png;base64,AA"] });
  expect(fake.searched).toEqual([]);
  expect(studio().turns[0].attachmentLabel).not.toContain("DOCS");
});

it("does not give a file as the source of what was seen in a picture", async () => {
  studio().setLibrary(false);
  fake.reply = "고양이입니다.";
  await studio().sendPrompt("이 사진은?", { images: ["data:image/png;base64,AA"] });
  studio().setLibrary(true);
  fake.reply = "집에서 삽니다. [1]";
  await studio().sendPrompt("이 동물은 어디에서 살아?");
  expect(studio().turns[3].sources).toEqual({ name: expect.any(String), basis: "none", passages: [], library: { others: [] } });
});

it("looks at the picture when no document has anything close", async () => {
  studio().setLibrary(false);
  fake.reply = "고양이입니다.";
  await studio().sendPrompt("이 사진은?", { images: ["data:image/png;base64,AA"] });
  studio().setLibrary(true);
  fake.found = { hits: [], byMeaning: false };
  fake.reply = "갈색입니다.";
  await studio().sendPrompt("무슨 색이야?");
  expect(fake.asked).toHaveLength(2);
  expect(studio().turns[3]).toMatchObject({ content: "갈색입니다.", sources: { fromPicture: true, library: { others: [] } } });
});
