import { beforeEach, expect, it, vi } from "vitest";
import type { ChatRequestPayload, StreamChunk } from "../types/studio";

const engine = vi.hoisted(() => ({
  read: [] as ChatRequestPayload[],
  asked: [] as ChatRequestPayload[],
  last: {} as Partial<StreamChunk>,
  during: async () => {},
}));

vi.mock("../lib/tauri", async (original) => ({
  ...(await original<typeof import("../lib/tauri")>()),
  dbCreateSession: async () => {},
  dbSaveMessage: async () => {},
  dbListSessions: async () => [],
  readAhead: async (_target: string, request: ChatRequestPayload) => void engine.read.push(request),
  streamChat: async (_target: string, request: ChatRequestPayload, onChunk: (c: StreamChunk) => void) => {
    engine.asked.push(request);
    onChunk({ token: `Reply to ${request.prompt}`, reasoning: "hm", done: false } as StreamChunk);
    await engine.during();
    onChunk({ token: "", reasoning: "", done: true, ...engine.last } as StreamChunk);
  },
}));

const { useStudioStore } = await import("./useStudioStore");
const send = (prompt: string) => useStudioStore.getState().sendPrompt(prompt);

beforeEach(() => {
  Object.assign(engine, { read: [], asked: [], last: {}, during: async () => {} });
  useStudioStore.setState({ turns: [], powerMode: "balanced", backendMode: "live", target: "x64" });
});

it("reads what the next question will be sent with, also when old messages drop out", async () => {
  for (let i = 0; i < 9; i++) {
    await send(`question ${i}`);
    expect(engine.read).toHaveLength(i + 1);
    if (i > 0) expect(engine.asked[i].history).toEqual(engine.read[i - 1].history);
  }
  expect(engine.asked[8].history).toHaveLength(12);
  expect(engine.asked[8].history[0].content).toBe("question 2");
});

it("does not think first in a chat with a picture, and keeps the setting for the others", async () => {
  useStudioStore.setState({ enableThink: true });
  await send("text only");
  await useStudioStore.getState().sendPrompt("what is this?", { images: ["data:image/png;base64,AA=="] });
  await send("where does it live?");
  expect(engine.asked.map((r) => r.enableThink)).toEqual([true, false, false]);
  expect(engine.read.map((r) => r.enableThink)).toEqual([true, false, false]);
  expect(useStudioStore.getState().enableThink).toBe(true);
  useStudioStore.setState({ turns: [] });
  await send("a new chat");
  expect(engine.asked[3].enableThink).toBe(true);
});

it("leaves the PC alone after Stop, after an error and in efficiency mode", async () => {
  engine.during = () => useStudioStore.getState().stopStreaming();
  await send("stopped");
  engine.during = async () => {};
  engine.last = { error: "HTTP 500" };
  await send("failed");
  engine.last = {};
  useStudioStore.setState({ powerMode: "efficiency" });
  await send("saving power");
  expect(engine.asked).toHaveLength(3);
  expect(engine.read).toEqual([]);
});
