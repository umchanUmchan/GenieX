import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HardwareInfo, MessageRow, StreamChunk } from "../types/studio";

type Chat = (params: unknown, onChunk: (c: StreamChunk) => void) => Promise<void>;

const createSession = vi.fn();
const saveMessage = vi.fn();
const loadMessages = vi.fn();
const deleteSession = vi.fn();
const mockChat = vi.fn<Chat>();
const cancelChat = vi.fn();
const loadModel = vi.fn();
const defaultChipset = vi.fn();
vi.mock("../lib/tauri", async (orig) => ({
  ...(await orig<typeof import("../lib/tauri")>()),
  dbCreateSession: (...a: unknown[]) => createSession(...a),
  dbSaveMessage: (m: MessageRow) => saveMessage(m),
  dbLoadMessages: (id: string) => loadMessages(id),
  dbDeleteSession: (id: string) => deleteSession(id),
  dbListSessions: async () => [],
  streamMockChat: (p: unknown, cb: (c: StreamChunk) => void) => mockChat(p, cb),
  cancelChat: () => cancelChat(),
  loadModel: (...a: unknown[]) => loadModel(...a),
  aihubStatus: async () => null,
  aihubDefaultChipset: (cpu: string) => defaultChipset(cpu),
}));

const { useStudioStore } = await import("./useStudioStore");
const { useModelStore } = await import("./useModelStore");
const { arenaSignal } = await import("../lib/arenaRunner");

const chunk = (patch: Partial<StreamChunk>): StreamChunk => ({
  token: "",
  reasoning: "",
  done: false,
  ttftMs: null,
  decodeTps: null,
  promptTps: null,
  engineBadge: "Mock",
  totalTokens: 0,
  promptTokens: null,
  cachedTokens: null,
  engineBuild: null,
  truncated: false,
  error: null,
  ...patch,
});
const studio = () => useStudioStore.getState();

beforeEach(() => {
  for (const f of [createSession, saveMessage, loadMessages, deleteSession, mockChat, loadModel, defaultChipset]) {
    f.mockReset();
  }
  mockChat.mockResolvedValue(undefined);
  cancelChat.mockReset();
  cancelChat.mockResolvedValue(undefined);
  useStudioStore.setState({ backendMode: "mock", target: "x64", turns: [], activeSessionId: null, isStreaming: false });
});

describe("beginner and expert mode", () => {
  it("keeps the turns and leaves pages the other mode does not have", () => {
    const turns = [{ id: "u1", role: "user" as const, content: "hi" }];
    useStudioStore.setState({ uiMode: "beginner", activeTab: "settings", openPane: "explorer", turns });
    studio().setUiMode("expert");
    expect(studio()).toMatchObject({ uiMode: "expert", activeTab: "chat", openPane: null, turns });
    useStudioStore.setState({ activeTab: "cloud", setupOpen: true });
    studio().setUiMode("beginner");
    expect(studio()).toMatchObject({ uiMode: "beginner", activeTab: "chat", setupOpen: false, turns });
  });

  it("gives the beginner screen the target of this PC", () => {
    const hardware = { isWosArm64: true } as HardwareInfo;
    useStudioStore.setState({ uiMode: "expert", target: "remote", hardware });
    studio().setUiMode("beginner");
    expect(studio().target).toBe("wos");
    useStudioStore.setState({ hardware: null });
  });

  it("does not switch while a reply is being generated", () => {
    useStudioStore.setState({ uiMode: "expert", isStreaming: true });
    studio().setUiMode("beginner");
    expect(studio().uiMode).toBe("expert");
  });
});

describe("a reply that repeats itself", () => {
  it("is stopped once, trimmed and saved without the repeats", async () => {
    mockChat.mockImplementation(async (_p, onChunk) => {
      onChunk(chunk({ token: "A whale. " }));
      for (let i = 0; i < 200; i++) onChunk(chunk({ token: "It is blue, very blue. " }));
      onChunk(chunk({ done: true, totalTokens: 9 }));
    });
    await studio().sendPrompt("hello");
    expect(cancelChat).toHaveBeenCalledTimes(1);
    const reply = studio().turns[1];
    expect(reply.looped).toBe(true);
    expect(reply.content.startsWith("A whale. ")).toBe(true);
    expect(reply.content.length).toBeLessThan(60);
    expect((saveMessage.mock.calls[1][0] as MessageRow).content).toBe(reply.content);
    expect(studio().isStreaming).toBe(false);
  });
});

describe("asking again", () => {
  const model = (id: string) => ({ id, displayName: id, category: "local", lane: "x64", capabilities: [], estRamGb: 1, installed: true });

  it("adds a reply and saves the question under its own id", async () => {
    mockChat.mockImplementation(async (_p, onChunk) => onChunk(chunk({ token: "answer", done: true })));
    await studio().sendPrompt("hello");
    await studio().askAgain();
    expect(studio().turns.map((t) => t.role)).toEqual(["user", "assistant", "assistant"]);
    expect(createSession).toHaveBeenCalledTimes(1);
    const saved = saveMessage.mock.calls.map(([m]) => m as MessageRow);
    expect(new Set(saved.filter((m) => m.role === "user").map((m) => m.id)).size).toBe(1);
    expect(new Set(saved.filter((m) => m.role === "assistant").map((m) => m.id)).size).toBe(2);
  });

  it("goes on with the larger model once it has answered", async () => {
    useStudioStore.setState({ activeModelId: "small", activeModelLane: "x64" });
    mockChat.mockImplementation(async (_p, onChunk) => onChunk(chunk({ token: "answer", done: true })));
    await studio().sendPrompt("hello");
    expect(await studio().askAgain(model("large"))).toBeNull();
    expect(mockChat.mock.calls[1][0]).toMatchObject({ modelId: "large", prompt: "hello" });
    expect(studio().activeModelId).toBe("large");
  });

  it("takes the model before back when the larger one gives no answer", async () => {
    useStudioStore.setState({ activeModelId: "small", activeModelLane: "x64" });
    mockChat.mockImplementationOnce(async (_p, onChunk) => onChunk(chunk({ token: "answer", done: true })));
    await studio().sendPrompt("hello");
    mockChat.mockImplementationOnce(async (_p, onChunk) => onChunk(chunk({ done: true, error: "OUT_OF_MEMORY: x" })));
    expect(await studio().askAgain(model("large"))).toBe("failed");
    expect(studio()).toMatchObject({ activeModelId: "small", isStreaming: false });
    mockChat.mockImplementationOnce(async (_p, onChunk) => {
      await studio().stopStreaming();
      onChunk(chunk({ done: true }));
    });
    expect(await studio().askAgain(model("large"))).toBe("stopped");
    expect(studio().activeModelId).toBe("small");
  });

  it("does nothing in an empty chat or during a reply", async () => {
    await studio().askAgain();
    useStudioStore.setState({ turns: [{ id: "u", role: "user", content: "hello" }], isStreaming: true });
    await studio().askAgain(model("large"));
    expect(mockChat).not.toHaveBeenCalled();
    expect(studio().activeModelId).not.toBe("large");
  });
});

describe("a reply that ran out of room", () => {
  it("is marked, kept and not treated as a failure", async () => {
    mockChat.mockImplementation(async (_p, onChunk) => {
      onChunk(chunk({ token: "The first half" }));
      onChunk(chunk({ done: true, truncated: true }));
    });
    await studio().sendPrompt("hello");
    expect(studio().turns[1]).toMatchObject({ content: "The first half", truncated: true, error: undefined });
  });
});

describe("a reply that is only thinking", () => {
  const ask = async (...chunks: Partial<StreamChunk>[]) => {
    mockChat.mockImplementation(async (_p, onChunk) => chunks.forEach((c) => onChunk(chunk(c))));
    await studio().sendPrompt("hello");
    return studio().turns[studio().turns.length - 1];
  };
  it("says so instead of offering to go on, also after the chat is opened again", async () => {
    const reply = await ask({ reasoning: "Hmm, wait." }, { done: true, truncated: true });
    expect(reply).toMatchObject({ content: "", truncated: undefined, error: expect.stringMatching(/^NO_ANSWER: /) });

    loadMessages.mockResolvedValue([saveMessage.mock.calls[1][0] as MessageRow]);
    await studio().openSession("s-1");
    expect(studio().turns[0]).toMatchObject({ content: "", reasoning: "Hmm, wait.", error: reply.error });
  });
  it("sees thinking that arrives as text, and leaves real answers alone", async () => {
    expect((await ask({ token: "<think>Hmm" }, { done: true })).error).toMatch(/^NO_ANSWER/);
    expect((await ask({ token: "<think>Hmm</think>" }, { done: true })).error).toMatch(/^NO_ANSWER/);
    expect((await ask({ token: "<think>Hmm</think>Yes." }, { done: true })).error).toBeUndefined();
    expect((await ask({ reasoning: "Hmm" }, { token: "Yes." }, { done: true })).error).toBeUndefined();
  });
  it("says nothing when the user stopped it", async () => {
    mockChat.mockImplementation(async (_p, onChunk) => {
      onChunk(chunk({ reasoning: "Hmm" }));
      await studio().stopStreaming();
      onChunk(chunk({ done: true }));
    });
    await studio().sendPrompt("hello");
    expect(studio().turns[1].error).toBeUndefined();
  });
});

describe("failed replies", () => {
  it("keeps the partial answer and restores it with the error", async () => {
    mockChat.mockImplementation(async (_p, onChunk) => {
      onChunk(chunk({ token: "Half an answer" }));
      onChunk(chunk({ done: true, error: "connection lost" }));
    });
    await studio().sendPrompt("hello");
    const reply = saveMessage.mock.calls[1][0] as MessageRow;

    loadMessages.mockResolvedValue([reply, { ...reply, id: "old", content: "[error] boom" }]);
    await studio().openSession("s-1");
    expect(studio().turns[0]).toMatchObject({ content: "Half an answer", error: "connection lost" });
    expect(studio().turns[1]).toMatchObject({ content: "", error: "boom" });
  });
});

describe("sending", () => {
  it("truncates the session title by code points", async () => {
    await studio().sendPrompt(`${"a".repeat(39)}\u{1F600}tail`);
    expect(createSession.mock.calls[0][1]).toBe(`${"a".repeat(39)}\u{1F600}`);
  });

  it("sends once when submitted twice before the session exists", async () => {
    await Promise.all([studio().sendPrompt("hello"), studio().sendPrompt("hello")]);
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(studio().turns).toHaveLength(2);
  });

  it("keeps chatting without a session when it cannot be created", async () => {
    createSession.mockRejectedValue(new Error("db locked"));
    await studio().sendPrompt("hello");
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(saveMessage).not.toHaveBeenCalled();
    expect(studio().activeSessionId).toBeNull();
    expect(studio().isStreaming).toBe(false);
  });

  it("does not delete the session whose reply is streaming", async () => {
    useStudioStore.setState({ activeSessionId: "s-1", isStreaming: true });
    await studio().deleteSession("s-1");
    expect(deleteSession).not.toHaveBeenCalled();
    await studio().deleteSession("s-2");
    expect(deleteSession).toHaveBeenCalledWith("s-2");
  });

  it("stops a running arena from the Chat tab's Stop", async () => {
    arenaSignal.cancelled = false;
    useStudioStore.setState({ isStreaming: true });
    await studio().stopStreaming();
    expect(arenaSignal.cancelled).toBe(true);
  });
});

describe("model store", () => {
  it("does not select a model for a target switched to while it loaded", async () => {
    useStudioStore.setState({ backendMode: "live", activeModelId: "before" });
    loadModel.mockImplementation(async () => {
      useStudioStore.setState({ target: "wos" });
      return { badge: "x64", loadMs: 1 };
    });
    await useModelStore.getState().loadId("x64.gguf", "x64 model", "k");
    expect(studio().activeModelId).toBe("before");
    expect(studio().loadedModelId).toBeNull();
  });

  it("keeps a chosen chipset when the store is opened again", async () => {
    useStudioStore.setState({ hardware: { cpuBrand: "Snapdragon" } as never });
    defaultChipset.mockResolvedValue("detected");
    await useModelStore.getState().refreshBridge();
    expect(useModelStore.getState().chipset).toBe("detected");
    useModelStore.getState().setChipset("chosen");
    await useModelStore.getState().refreshBridge();
    expect(useModelStore.getState().chipset).toBe("chosen");
  });
});
