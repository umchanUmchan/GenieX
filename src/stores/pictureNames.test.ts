import { beforeEach, expect, it, vi } from "vitest";
import { INSTRUCTION } from "../lib/chatHistory";
import { NAME_THINGS } from "../lib/pictureNames";
import type { ChatRequestPayload, StreamChunk } from "../types/studio";

const fake = vi.hoisted(() => ({
  asked: [] as ChatRequestPayload[],
  read: [] as ChatRequestPayload[],
  /** Replies to hand out, one a request. */
  next: [] as Partial<StreamChunk>[],
  during: null as null | (() => void),
}));

vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  dbCreateSession: async () => {},
  dbSaveMessage: async () => {},
  dbListSessions: async () => [],
  cancelChat: async () => {},
  readAhead: async (_target: string, request: ChatRequestPayload) => void fake.read.push(request),
  streamChat: async (_target: string, request: ChatRequestPayload, onChunk: (c: StreamChunk) => void) => {
    fake.asked.push({ ...request });
    fake.during?.();
    onChunk({ token: "", reasoning: "", done: true, ttftMs: null, ...fake.next.shift() } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const studio = () => useStudioStore.getState();
const images = ["data:image/png;base64,AA"];

beforeEach(() => {
  Object.assign(fake, { asked: [], read: [], next: [], during: null });
  useStudioStore.setState({
    turns: [],
    activeSessionId: null,
    document: null,
    library: false,
    powerMode: "balanced",
    backendMode: "live",
    target: "x64",
    temperature: 0.6,
    caps: { vision: true } as never,
    activeModelId: "local-gguf/Qwen3.5-4B-Q4_0.gguf",
  });
});

it("asks for the names in English first, and then the question with their Korean names", async () => {
  fake.next = [{ token: "great white shark, ocean" }, { token: "상어가 보입니다.", ttftMs: 100 }];
  await studio().sendPrompt("이게 뭐야?", { images });

  const [names, answer] = fake.asked;
  const shown = [INSTRUCTION, { role: "user", content: "이게 뭐야?", images }];
  expect(names).toMatchObject({ prompt: NAME_THINGS, temperature: 0, images: [], history: shown });
  // Up to the picture both are the same, so the engine reads it once.
  expect(answer).toMatchObject({ prompt: "(사진 속 이름: shark 상어)\n\n이게 뭐야?", temperature: 0.6, images: [], history: shown });
  expect(answer.maxTokens).toBeUndefined();

  // The chat shows and replays the question as it was asked.
  expect(studio().turns.map((t) => t.content)).toEqual(["이게 뭐야?", "상어가 보입니다."]);
  expect(studio().turns[1].ttftMs).toBeGreaterThanOrEqual(100);
  expect(fake.read[0].history).toEqual([...shown, { role: "assistant", content: "상어가 보입니다." }]);

  await studio().sendPrompt("어디에 살아?");
  expect(fake.asked).toHaveLength(3);
  expect(fake.asked[2]).toMatchObject({ prompt: "어디에 살아?", temperature: 0.6 });
});

it("asks the question as it is when no name is known, or the first try failed", async () => {
  for (const first of [{ token: "sky, water" }, { error: "CONNECTION_LOST" }]) {
    fake.asked = [];
    fake.next = [first, { token: "하늘입니다." }];
    await studio().sendPrompt("이게 뭐야?", { images });
    expect(fake.asked[1]).toMatchObject({ prompt: "이게 뭐야?", images, history: [INSTRUCTION] });
    expect(studio().turns[studio().turns.length - 1]).toMatchObject({ content: "하늘입니다." });
    expect(studio().turns[studio().turns.length - 1].error).toBeFalsy();
  }
});

it("does not ask the question after Stop", async () => {
  fake.during = () => void studio().stopStreaming();
  fake.next = [{ token: "shark" }];
  await studio().sendPrompt("이게 뭐야?", { images });
  expect(fake.asked).toHaveLength(1);
  expect(studio().isStreaming).toBe(false);
  expect(fake.read).toEqual([]);
});

it("asks nothing first in English, or of another model", async () => {
  await studio().sendPrompt("What is this?", { images });
  useStudioStore.setState({ activeModelId: "local-gguf/Qwen3-VL-2B-Instruct-Q4_0.gguf" });
  await studio().sendPrompt("이게 뭐야?", { images });
  expect(fake.asked.map((r) => r.prompt)).toEqual(["What is this?", "이게 뭐야?"]);
  for (const r of fake.asked) expect(r).toMatchObject({ images, history: [INSTRUCTION] });
});
