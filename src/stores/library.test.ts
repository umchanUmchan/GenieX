import { beforeEach, expect, it, vi } from "vitest";
import { attachDocument } from "../lib/document";
import type { ChatRequestPayload, LibraryFound, LibraryStatus, MessageRow, StreamChunk } from "../types/studio";

const fake = vi.hoisted(() => ({
  asked: [] as ChatRequestPayload[],
  searched: [] as { question: string; words: string; before: string; path: string | null; limit: number }[],
  saved: [] as MessageRow[],
  found: { hits: [], byMeaning: true } as LibraryFound,
  reply: "",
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
    onChunk({ token: fake.reply, reasoning: "", done: true } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const { useLibraryStore } = await import("./useLibraryStore");
const studio = () => useStudioStore.getState();
const file = { id: 1, name: "안내서.docx", path: "C:\\업무\\안내서.docx", place: "업무", modified: 0 };
const hit = { head: "보안", text: "잃어버리면 24시간 이내에 알린다.", page: null, seq: 0, title: "직원 안내서", file, closeness: 0.6 };
const folder = { id: 1, path: "C:\\업무", name: "업무", paused: false, missing: false, total: 414, read: 414, failed: 2, understood: 412 };

beforeEach(() => {
  Object.assign(fake, { asked: [], searched: [], saved: [], reply: "24시간 이내입니다. [1]", found: { hits: [hit], byMeaning: true }, during: async () => {} });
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

it("knows itself which file an answer is from", async () => {
  await studio().sendPrompt("노트북을 잃어버리면 며칠 안에 알려야 해?");
  await studio().sendPrompt("그럼 그 내용은 어느 파일에 있어?");
  expect(fake.searched).toHaveLength(1);
  expect(fake.asked).toHaveLength(1);
  expect(studio().isStreaming).toBe(false);
  expect(studio().turns[3]).toMatchObject({ content: expect.stringContaining("**안내서.docx** (업무) [1]"), sources: { basis: "cited", passages: [{ file }], claim: "24시간 이내입니다. [1]" } });
  expect(JSON.parse(fake.saved[3].sources!)).toEqual(studio().turns[3].sources);
});

it("answers the question before anew when the file looks wrong", async () => {
  await studio().sendPrompt("방문객 주차 요금은 어떻게 돼?");
  await studio().sendPrompt("10분 넘으면 얼마야?");
  await studio().sendPrompt("방금 말한 내용은 어느 문서에 나와?");
  await studio().askAgain();
  // As it was asked the first time, but reading further.
  expect(fake.searched).toHaveLength(3);
  expect(fake.searched[2]).toEqual({ ...fake.searched[1], limit: 16 });
  expect(fake.asked[2].prompt).toContain("질문: 10분 넘으면 얼마야?");
  expect(JSON.stringify([fake.asked[2].prompt, fake.asked[2].history])).not.toContain("어느 문서");
  expect(studio().turns.map((t) => t.role).join()).toBe("user,assistant,user,assistant,user,assistant,assistant");
  expect(studio().turns[6]).toMatchObject({ content: fake.reply, sources: { passages: [{ file }] } });
});

it("has nothing to search for when no document was asked before", async () => {
  studio().setLibrary(false);
  await studio().sendPrompt("안녕?");
  studio().setLibrary(true);
  await studio().sendPrompt("어느 파일이야?");
  await studio().askAgain();
  expect(fake.searched).toEqual([]);
  expect(fake.asked).toHaveLength(1);
  expect(studio().turns[3].content).toContain("파일이 없습니다");
});
