import { create } from "zustand";
import { stopArena } from "../lib/arenaRunner";
import { chatHistory } from "../lib/chatHistory";
import {
  cancelChat,
  dbCreateSession,
  dbDeleteSession,
  dbListSessions,
  dbLoadMessages,
  dbSaveMessage,
  fetchHardwareInfo,
  fetchModelCatalog,
  fetchRuntimeStatus,
  librarySearch,
  listenRuntimeLog,
  modelCapabilities,
  readAhead,
  storeSnapshot,
  sttStatus,
  streamChat,
  streamMockChat,
} from "../lib/tauri";
import { isTauri } from "@tauri-apps/api/core";
import { installedModels, modelsForTarget, replacementModel } from "../lib/storeLogic";
import { loadSettings, saveSettings, settingsChanged, takeThinkReset, thinkIsSaved } from "../lib/settings";
import { requestDevice } from "../lib/device";
import {
  answerSources,
  documentHistory,
  documentRequest,
  fits,
  quoteFor,
  sourcesBesidePicture,
  withoutCitations,
  type DocumentRequest,
} from "../lib/document";
import {
  cannotTell,
  fromPictureSources,
  notInDocument,
  pictureOnly,
  saysPicture,
  sortsFirst,
  whichOne,
  withoutDocumentQuestions,
} from "../lib/pictureAgain";
import { koreanNames, NAME_THINGS, NAME_TOKENS, namesThingsFirst, withNames } from "../lib/pictureNames";
import { aboutOther, AGAIN_TEMPERATURE, hasPicture, lastQuestion } from "../lib/askAgain";
import { asksBriefly, libraryQuery, libraryRequest, librarySources, nothingFound, placesIn, saidBefore, searchable, type LibraryRequest } from "../lib/library";
import { aboutSomething, asksOnlyWhere, questionMeant, whichFile } from "../lib/whichFile";
import { loopCut } from "../lib/replyLoop";
import { speak, stopSpeaking } from "../lib/tts";
import { useLibraryStore } from "./useLibraryStore";
import { replyRecorder } from "./useTelemetryStore";
import type {
  AnswerSources,
  AttachedDocument,
  BackendMode,
  ChatRequestPayload,
  ChatTurn,
  ComputeDevice,
  HardwareInfo,
  Language,
  Theme,
  LogLine,
  ModelCaps,
  ModelCatalogEntry,
  PowerMode,
  RuntimeStatus,
  SessionRow,
  StreamChunk,
  SttStatus,
  TargetMode,
  UiMode,
  WorkbenchTab,
} from "../types/studio";

export type SidePane = "explorer" | "inspector";

interface StudioState {
  uiMode: UiMode;
  language: Language;
  theme: Theme;
  /** False until the first model scan ends, so "no models" is not shown too early. */
  catalogLoaded: boolean;
  target: TargetMode;
  backendMode: BackendMode;
  activeTab: WorkbenchTab;
  powerMode: PowerMode;
  device: ComputeDevice;
  temperature: number;
  contextLength: number;
  enableThink: boolean;
  drawerCollapsed: boolean;
  autoUpdateCheck: boolean;
  showUnsupported: boolean;
  /** Side pane shown over the page when the window is too narrow to dock it. */
  openPane: SidePane | null;
  setupOpen: boolean;
  hardware: HardwareInfo | null;
  runtime: RuntimeStatus | null;
  models: ModelCatalogEntry[];
  activeModelId: string;
  /** Model the engine has been asked to load from the Model Store (null until then). */
  loadedModelId: string | null;
  /** Input capabilities of the active model (vision/audio); null until resolved. */
  caps: ModelCaps | null;
  /** whisper.cpp status for the speech-to-text stage of the audio router. */
  stt: SttStatus | null;
  /** Read finished replies aloud with the OS voices. */
  ttsEnabled: boolean;
  activeModelLane: string;
  isStreaming: boolean;
  lastTtftMs: number;
  lastDecodeTps: number;
  sessions: SessionRow[];
  activeSessionId: string | null;
  turns: ChatTurn[];
  /** Questions are about this document until it is taken off or another chat is opened. */
  document: AttachedDocument | null;
  /** Questions are about all of "내 문서". Never together with `document`. */
  library: boolean;
  logs: LogLine[];
  init: () => Promise<void>;
  refreshHardware: () => Promise<void>;
  refreshRuntime: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
  setUiMode: (mode: UiMode) => void;
  setLanguage: (language: Language) => void;
  setTheme: (theme: Theme) => void;
  setTarget: (target: TargetMode) => void;
  setBackendMode: (mode: BackendMode) => void;
  setActiveTab: (tab: WorkbenchTab) => void;
  setPowerMode: (mode: PowerMode) => void;
  setDevice: (device: ComputeDevice) => void;
  setTemperature: (temp: number) => void;
  setContextLength: (ctx: number) => void;
  setEnableThink: (on: boolean) => void;
  setSetupOpen: (open: boolean) => void;
  refreshCaps: () => Promise<void>;
  refreshStt: () => Promise<void>;
  setTtsEnabled: (on: boolean) => void;
  setAutoUpdateCheck: (on: boolean) => void;
  setShowUnsupported: (on: boolean) => void;
  toggleDrawer: () => void;
  togglePane: (pane: SidePane) => void;
  closePane: () => void;
  selectModel: (model: ModelCatalogEntry) => void;
  newSession: () => void;
  openSession: (id: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  sendPrompt: (
    prompt: string,
    opts?: {
      images?: string[];
      /** 16 kHz mono WAV Data URLs sent as `input_audio` (native route only). */
      audios?: string[];
      /** Label for the user turn; computed by the router when omitted. */
      attachmentLabel?: string;
      /** Mock mode only. */
      hasAudio?: boolean;
      /** This is the last question of the chat once more: only a new reply is added. */
      again?: boolean;
    },
  ) => Promise<void>;
  /**
   * Answers the last question again, with a larger model if one is given. Chats go on with that
   * model, unless it gives no answer: then the one before comes back and the result says why.
   * `about` changes what the question is about: no document any more, or the one attached now.
   */
  askAgain: (bigger?: ModelCatalogEntry, about?: "nothing" | "document") => Promise<"failed" | "stopped" | null>;
  stopStreaming: () => Promise<void>;
  setDocument: (document: AttachedDocument | null) => void;
  setLibrary: (on: boolean) => void;
  appendLog: (source: string, message: string) => void;
}

function nowTime(): string {
  return new Date().toTimeString().slice(0, 8);
}

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

let logListenerStarted = false;
let capsTicket = 0;
/** Stop was pressed during the current reply. */
let stopPressed = false;

// A failed reply is stored in `content` alone (no schema change): the partial answer, this
// marker (U+001E does not occur in model text), then the error. Without a partial answer the
// row is "[error] ...", as older rows are.
const ERROR_MARK = "\u001e[error] ";

function packReply(content: string, error?: string): string {
  if (!error) return content;
  return content ? `${content}${ERROR_MARK}${error}` : `[error] ${error}`;
}

function unpackReply(stored: string): { content: string; error?: string } {
  const at = stored.lastIndexOf(ERROR_MARK);
  if (at !== -1) return { content: stored.slice(0, at), error: stored.slice(at + ERROR_MARK.length) };
  if (stored.startsWith("[error] ")) return { content: "", error: stored.slice(8) };
  return { content: stored };
}

/** The visible answer of a reply (reasoning traces removed). */
function splitAnswer(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/, "").replace(/<think>[\s\S]*$/i, "").trim();
}

/** Written by an older or newer version perhaps: anything unexpected counts as no sources. */
function unpackSources(stored: string | null | undefined): AnswerSources | undefined {
  try {
    const s = JSON.parse(stored ?? "null") as AnswerSources | null;
    return s && typeof s.name === "string" && Array.isArray(s.passages) ? s : undefined;
  } catch {
    return undefined;
  }
}

const LOG_LIMIT = 5000;

/** An engine prints hundreds of lines while it loads a model: they reach the screen in batches. */
let pendingLogs: LogLine[] = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let logCount = 0;

function queueLog(source: string, message: string) {
  pendingLogs.push({ id: String(++logCount), ts: nowTime(), source, message });
}

function flushLogs() {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  const lines = pendingLogs;
  pendingLogs = [];
  useStudioStore.setState((s) => ({ logs: [...s.logs, ...lines].slice(-LOG_LIMIT) }));
}

/** Set by the user, now or before this start. Read before anything is saved in this run. */
let thinkChosen = thinkIsSaved();

export const useStudioStore = create<StudioState>((set, get) => ({
  target: "x64",
  backendMode: "live",
  activeTab: "chat",
  ...loadSettings(),
  openPane: null,
  catalogLoaded: false,
  setupOpen: false,
  hardware: null,
  runtime: null,
  models: [],
  loadedModelId: null,
  caps: null,
  stt: null,
  isStreaming: false,
  lastTtftMs: 0,
  lastDecodeTps: 0,
  sessions: [],
  activeSessionId: null,
  turns: [],
  document: null,
  library: false,
  logs: [
    {
      id: "l-0",
      ts: nowTime(),
      source: "studio_boot",
      message: "GenieX Studio Workbench initialized (Dual-backend orchestrator, SQLite, Job Object)",
    },
  ],

  init: async () => {
    if (!logListenerStarted) {
      logListenerStarted = true;
      await listenRuntimeLog((source, message) => {
        queueLog(source, message);
        flushTimer ??= setTimeout(flushLogs, 100);
      });
    }
    await get().refreshHardware();
    await get().refreshRuntime();
    await get().refreshCatalog();
    void get().refreshStt();
    void get().refreshCaps();
    try {
      set({ sessions: await dbListSessions() });
    } catch (err) {
      get().appendLog("storage", `Failed to load sessions: ${String(err)}`);
    }

    // First-run: the x64 engine is not bundled, so guide the user to install it.
    // The beginner screen has its own guide for this.
    const { backendMode, target, runtime, uiMode } = get();
    if (uiMode === "expert" && backendMode === "live" && target === "x64" && runtime && !runtime.x64.ready) {
      set({ setupOpen: true });
    }
  },

  refreshHardware: async () => {
    try {
      const hw = await fetchHardwareInfo();
      const autoTarget: TargetMode = hw.isWosArm64 ? "wos" : "x64";
      // Once after an update from 0.4.2 or older: see `takeThinkReset`.
      const reset = !get().hardware && takeThinkReset() && !hw.isWosArm64;
      set((s) => ({
        hardware: hw,
        target: s.hardware ? s.target : autoTarget,
        enableThink: reset ? false : s.hardware || thinkChosen ? s.enableThink : hw.isWosArm64,
      }));
      get().appendLog(
        "hardware_probe",
        `OS=${hw.osName} ${hw.osVersion} | Arch=${hw.arch} | CPU=${hw.cpuBrand} | RAM=${hw.usedRamGb}/${hw.totalRamGb}GB | DXCore adapters=${hw.adapters.length} | geniex=${hw.geniexDetected}`,
      );
      hw.adapters.forEach((a, idx) => {
        get().appendLog(
          "dxcore",
          `Adapter[${idx}] kind=${a.kind} hw=${a.isHardware} compute=${a.supportsCompute} gfx=${a.supportsGraphics} discrete=${a.isDiscreteGpu} vram=${a.dedicatedMb ?? "-"}MB luid=${a.luid ?? "-"} name="${a.name}"`,
        );
      });
    } catch (err) {
      get().appendLog("hardware_probe", `Probe failed: ${String(err)}`);
    }
  },

  refreshRuntime: async () => {
    try {
      set({ runtime: await fetchRuntimeStatus() });
    } catch (err) {
      get().appendLog("runtime", `Status failed: ${String(err)}`);
    }
  },

  refreshCatalog: async () => {
    try {
      // Live mode lists what is on this PC. The sample catalog is for the mock simulator, and
      // gives model names to ask a remote host for.
      const { backendMode, target } = get();
      const real = backendMode === "live" && target !== "remote" && isTauri();
      const models = real ? installedModels(await storeSnapshot()) : await fetchModelCatalog();
      set((s) => {
        // The target or mode may have changed while `geniex list` was running.
        if (s.target !== target || s.backendMode !== backendMode) return {};
        const next = real ? replacementModel(s.activeModelId, modelsForTarget(models, target)) : undefined;
        return {
          models,
          ...(next ? { activeModelId: next.id, activeModelLane: next.lane } : {}),
        };
      });
    } catch (err) {
      get().appendLog("catalog", `Failed to load catalog: ${String(err)}`);
    } finally {
      set({ catalogLoaded: true });
    }
  },

  refreshCaps: async () => {
    const { backendMode, target, activeModelId } = get();
    const ticket = ++capsTicket;
    if (backendMode === "mock") {
      set({ caps: { vision: true, audio: true, reason: "mock simulator" } });
      return;
    }
    try {
      const caps = await modelCapabilities(target, activeModelId);
      if (ticket === capsTicket) set({ caps });
    } catch (err) {
      if (ticket === capsTicket) set({ caps: null });
      get().appendLog("capabilities", `Could not read model capabilities: ${String(err)}`);
    }
  },

  refreshStt: async () => {
    try {
      set({ stt: await sttStatus() });
    } catch (err) {
      get().appendLog("stt", `Could not read speech-to-text status: ${String(err)}`);
    }
  },

  setTtsEnabled: (on) => {
    if (!on) stopSpeaking();
    set({ ttsEnabled: on });
  },

  setUiMode: (uiMode) => {
    const { isStreaming, activeTab, hardware, target, backendMode, setTarget, setBackendMode } = get();
    // A reply or an arena run belongs to the target it started on.
    if (isStreaming || uiMode === get().uiMode) return;
    if (uiMode === "expert") {
      set({ uiMode, openPane: null, activeTab: activeTab === "settings" ? "chat" : activeTab });
      return;
    }
    set({ uiMode, openPane: null, setupOpen: false, activeTab: activeTab === "models" || activeTab === "library" ? activeTab : "chat" });
    // The beginner screen cannot change these, so give it the ones that fit this PC.
    const own: TargetMode = hardware?.isWosArm64 ? "wos" : "x64";
    if (hardware && target !== own) setTarget(own);
    if (backendMode === "mock" && isTauri()) setBackendMode("live");
  },

  setTarget: (target) => {
    set({ target, loadedModelId: null });
    get().appendLog("orchestrator", `Switched execution target to "${target}"`);
    void get().refreshCatalog();
  },

  setBackendMode: (backendMode) => {
    set({ backendMode });
    get().appendLog("orchestrator", `Backend mode: ${backendMode}`);
    void get().refreshCatalog();
  },

  setActiveTab: (activeTab) => set({ activeTab, openPane: null }),
  setPowerMode: (powerMode) => set({ powerMode }),
  setDevice: (device) => {
    set({ device });
    get().appendLog("orchestrator", `Compute device: ${device} (applies when the next message loads the model)`);
  },
  setTemperature: (temperature) => set({ temperature }),
  setAutoUpdateCheck: (autoUpdateCheck) => set({ autoUpdateCheck }),
  setShowUnsupported: (showUnsupported) => set({ showUnsupported }),
  setLanguage: (language) => set({ language }),
  setTheme: (theme) => set({ theme }),
  setContextLength: (contextLength) => set({ contextLength }),
  setEnableThink: (enableThink) => {
    thinkChosen = true;
    // Chosen now, so there is nothing left to take back.
    takeThinkReset();
    set({ enableThink });
  },
  setSetupOpen: (setupOpen) => set({ setupOpen }),
  toggleDrawer: () => set((s) => ({ drawerCollapsed: !s.drawerCollapsed })),
  togglePane: (pane) => set((s) => ({ openPane: s.openPane === pane ? null : pane })),
  closePane: () => set({ openPane: null }),

  selectModel: (model) => {
    set({
      activeModelId: model.id,
      activeModelLane: model.lane,
      activeTab: "chat",
      openPane: null,
    });
    get().appendLog("registry", `Selected model "${model.id}" (${model.lane})`);
  },

  newSession: () => {
    if (get().isStreaming) return;
    set({ activeSessionId: null, turns: [], document: null, library: false, activeTab: "chat", openPane: null });
  },

  openSession: async (id) => {
    if (get().isStreaming) return;
    try {
      const rows = await dbLoadMessages(id);
      const turns: ChatTurn[] = rows.map((m) => ({
        id: m.id,
        role: m.role,
        ...unpackReply(m.content),
        reasoning: m.reasoning ?? undefined,
        attachmentLabel: m.attachmentLabel ?? undefined,
        engineBadge: m.engineBadge ?? undefined,
        ttftMs: m.ttftMs ?? undefined,
        decodeTps: m.decodeTps ?? undefined,
        totalTokens: m.totalTokens ?? undefined,
        sources: unpackSources(m.sources),
      }));
      set({
        activeSessionId: id,
        activeTab: "chat",
        openPane: null,
        // Clicking the open chat again changes nothing; another one was about something else.
        ...(id === get().activeSessionId ? {} : { document: null, library: Boolean(lastQuestion(turns)?.library) }),
        turns,
      });
    } catch (err) {
      get().appendLog("storage", `Failed to open session: ${String(err)}`);
    }
  },

  deleteSession: async (id) => {
    // The reply being streamed belongs to the open session and could no longer be saved.
    if (get().isStreaming && get().activeSessionId === id) return;
    try {
      await dbDeleteSession(id);
      set((s) => ({
        sessions: s.sessions.filter((x) => x.id !== id),
        ...(s.activeSessionId === id ? { activeSessionId: null, turns: [], document: null, library: false } : {}),
      }));
    } catch (err) {
      get().appendLog("storage", `Failed to delete session: ${String(err)}`);
    }
  },

  setLibrary: (library) => set((s) => ({ library, document: library ? null : s.document })),

  setDocument: (document) => {
    set((s) => ({ document, library: s.library && !document }));
    const { backendMode, target, isStreaming, activeModelId, powerMode, contextLength, language, turns, caps, temperature } = get();
    if (!document || backendMode === "mock" || isStreaming || powerMode === "efficiency") return;
    // A short document is read while the question is being typed. The words here only choose the
    // language; if the question comes in the other one, the document is read again.
    const about = documentRequest(document, language === "ko" ? "질문" : "question", turns, contextLength);
    if (about.shown.length < document.passages.length) return;
    void readAhead(target, {
      model: activeModelId,
      prompt: "",
      history: documentHistory(about, turns, caps?.vision, contextLength, activeModelId),
      images: [],
      audios: [],
      temperature,
      nCtx: contextLength,
      powerMode,
      enableThink: false,
      device: requestDevice(get(), target, activeModelId),
    }).catch((err) => get().appendLog("orchestrator", `Reading ahead failed: ${String(err)}`));
  },

  stopStreaming: async () => {
    if (!get().isStreaming) return;
    stopPressed = true;
    get().appendLog("orchestrator", "Cancel requested");
    // Also flags a running arena to stop: cancelling its current request alone would not.
    await stopArena();
  },

  sendPrompt: async (prompt, opts) => {
    const clean = prompt.trim();
    if (!clean || get().isStreaming) return;

    const images = opts?.images ?? [];
    const audios = opts?.audios ?? [];
    const hasImage = images.length > 0;
    const hasAudio = Boolean(opts?.hasAudio) || audios.length > 0;
    const state = get();
    const { target, activeModelId, backendMode } = state;
    const last = opts?.again ? lastQuestion(state.turns) : null;
    // What was said before the question.
    const past = last ? state.turns.slice(0, last.at) : state.turns;

    // A question with a picture or a recording is about that, not about the document. One that is
    // asked again is still about what it was about, whatever is attached by now.
    const alone = !hasImage && !audios.length;
    const doc = alone && (!last || last.document?.name === state.document?.name) ? state.document : null;
    const inLibrary = alone && state.library && backendMode === "live" && (!last || last.library);
    // Replies it has had, for a document those about this one: the question may have been about
    // another before.
    const tries = state.turns
      .slice(past.length)
      .filter((t) => t.role === "assistant" && t.content.trim() && (!doc || t.sources?.name === doc.name)).length;

    const attachmentLabel =
      (doc ? `DOC ${doc.name}` : inLibrary ? `DOCS ${searchable(useLibraryStore.getState().status)}` : undefined) ??
      opts?.attachmentLabel ??
      (hasImage && hasAudio
        ? `BASE64_IMAGE x${images.length} + WHISPER_STT`
        : hasImage
          ? `BASE64_IMAGE x${images.length}`
          : hasAudio
            ? "WHISPER_STT · mic_16k.wav"
            : undefined);

    // Mark as streaming before the first await, so a double Enter cannot send twice.
    stopPressed = false;
    const userId = last?.turn.id ?? newId("u");
    const assistantId = newId("a");
    set((s) => ({
      isStreaming: true,
      turns: [
        ...s.turns,
        ...(last
          ? []
          : [
              {
                id: userId,
                role: "user" as const,
                content: clean,
                attachmentLabel,
                images: hasImage ? images : undefined,
                audios: audios.length ? audios : undefined,
              },
            ]),
        { id: assistantId, role: "assistant", content: "", engineBadge: "Starting..." },
      ],
    }));

    // Lazily create the persisted session from the first prompt. If that fails the chat goes
    // on unsaved, and the next prompt tries again.
    let sessionId = state.activeSessionId;
    if (!sessionId) {
      const id = newId("s");
      // Cut by code points: half a surrogate pair makes the IPC call fail.
      const title = Array.from(clean.replace(/\s+/g, " ")).slice(0, 40).join("");
      try {
        await dbCreateSession(id, title, activeModelId, target);
        sessionId = id;
        set({ activeSessionId: id });
      } catch (err) {
        get().appendLog("storage", `Failed to create session: ${String(err)}`);
      }
    }
    if (sessionId) {
      try {
        await dbSaveMessage({
          id: userId,
          sessionId,
          role: "user",
          content: clean,
          attachmentLabel: attachmentLabel ?? null,
        });
      } catch (err) {
        get().appendLog("storage", `Failed to save message: ${String(err)}`);
      }
    }

    let looped = false;
    const apply = (raw: StreamChunk) => {
      // What still arrives after the stop is more of the same.
      const chunk = looped ? { ...raw, token: "", reasoning: "" } : raw;
      set((s) => ({
        lastTtftMs: chunk.ttftMs ?? s.lastTtftMs,
        lastDecodeTps: chunk.decodeTps ?? s.lastDecodeTps,
        turns: s.turns.map((t) =>
          t.id === assistantId
            ? {
                ...t,
                content: t.content + chunk.token,
                reasoning: chunk.reasoning ? (t.reasoning ?? "") + chunk.reasoning : t.reasoning,
                engineBadge: chunk.engineBadge || t.engineBadge,
                ttftMs: chunk.ttftMs ?? t.ttftMs,
                decodeTps: chunk.decodeTps ?? t.decodeTps,
                totalTokens: chunk.totalTokens || t.totalTokens,
                error: chunk.error ?? t.error,
                truncated: chunk.truncated || t.truncated,
              }
            : t,
        ),
      }));
      if (looped || !chunk.token) return;
      const content = get().turns.find((t) => t.id === assistantId)?.content ?? "";
      const cut = loopCut(content);
      if (cut === null) return;
      looped = true;
      set((s) => ({
        turns: s.turns.map((t) => (t.id === assistantId ? { ...t, content: content.slice(0, cut).trimEnd(), looped } : t)),
      }));
      get().appendLog("orchestrator", "Reply stopped: the model kept repeating itself");
      if (!chunk.done) void cancelChat().catch((err) => get().appendLog("orchestrator", `Cancel failed: ${String(err)}`));
    };

    stopSpeaking();
    let sent: ChatRequestPayload | undefined;
    let about: DocumentRequest | LibraryRequest | null = null;
    let fromPicture = false;
    let stoppedLooking = false;
    // "어느 파일에 있어?" asked again: the answer it was about looks wrong, so that one is given anew.
    const meant = (inLibrary || doc) && tries ? questionMeant(clean, past, !inLibrary) : -1;
    const asked = meant < 0 ? clean : past[meant].content;
    const before = meant < 0 ? past : past.slice(0, meant);
    const patch = (change: Partial<ChatTurn>) => set((s) => ({ turns: s.turns.map((t) => (t.id === assistantId ? { ...t, ...change } : t)) }));
    /** The reply to a question of the app's own, which the user does not see. Null when it failed. */
    const askQuietly = async (request: ChatRequestPayload): Promise<string | null> => {
      let answer = "";
      let failed: string | undefined;
      const record = replyRecorder({ source: "chat", target, model: request.model, device: request.device, contextLength: request.nCtx });
      try {
        await streamChat(target, request, (chunk) => {
          record(chunk);
          if (chunk.error) failed = chunk.error;
          if (!chunk.token || looped) return;
          answer += chunk.token;
          const cut = loopCut(answer);
          if (cut === null) return;
          looped = true;
          answer = answer.slice(0, cut).trimEnd();
          if (!chunk.done) void cancelChat().catch((err) => get().appendLog("orchestrator", `Cancel failed: ${String(err)}`));
        });
      } catch (err) {
        failed = String(err);
      }
      if (failed) get().appendLog("orchestrator", `Looking at the picture failed: ${failed}`);
      return failed || stopPressed ? null : answer;
    };
    /** A question that follows one about a picture, when the documents had no answer to it. */
    const lookAtPicture = async (request: ChatRequestPayload, sort: ChatRequestPayload[]) => {
      patch({ looking: true });
      let isAboutIt = !sort.length;
      for (const which of sort) {
        const said = await askQuietly(which);
        isAboutIt = said !== null && saysPicture(splitAnswer(said));
        if (isAboutIt || said === null) break;
      }
      const answer = isAboutIt ? await askQuietly(request) : null;
      patch({ looking: undefined });
      stoppedLooking = stopPressed;
      if (answer === null || cannotTell(splitAnswer(answer))) return;
      fromPicture = true;
      patch({ content: answer, reasoning: undefined, truncated: undefined });
    };
    try {
      // There is nothing to search for in "어느 파일에 있어?" itself.
      const where = (inLibrary || doc) && (!tries || (asksOnlyWhere(clean, !inLibrary) && meant < 0)) ? whichFile(clean, past, !inLibrary) : null;
      if (where) {
        // The app knows, so nothing is searched and the model is not asked.
      } else if (inLibrary) {
        const again = tries ? saidBefore(state.turns.slice(before.length)) : null;
        about = libraryRequest(await librarySearch(libraryQuery(asked, before, tries)), asked, state.contextLength, tries, asksBriefly(target, activeModelId, again));
      } else if (doc) {
        // "내 문서" may know this file, and then finds more in it than its words show.
        const search = doc.path && !fits(doc, state.contextLength) && backendMode === "live";
        const found = search ? await librarySearch(libraryQuery(asked, before, tries, doc.path)).catch(() => null) : null;
        about = documentRequest(doc, asked, aboutSomething(before), state.contextLength, tries, found ? placesIn(doc, found) : []);
      }
      const history = about
        ? documentHistory(about, before, state.caps?.vision, state.contextLength, activeModelId)
        : chatHistory(before, hasImage, state.caps?.vision, asked, state.contextLength, activeModelId);
      if (!where) get().appendLog("ipc_channel", `POST ${backendMode} stream target=${target} model=${activeModelId} history=${history.length}`);

      if (where) {
        patch({ ...where, engineBadge: inLibrary ? "My_Docs" : "Document" });
      } else if (stopPressed) {
        // Stopped while the documents were searched: the model is not asked.
      } else if (inLibrary && about && !about.shown.length) {
        set((s) => ({
          turns: s.turns.map((t) => (t.id === assistantId ? { ...t, content: nothingFound(asked), engineBadge: "My_Docs" } : t)),
        }));
      } else if (backendMode === "mock") {
        await streamMockChat(
          { target, modelId: activeModelId, prompt: asked, hasImage, hasAudio },
          apply,
        );
      } else {
        // Finding a fact leaves no room for invention, and thinking first takes minutes on a
        // plain PC. Both are as they were when the models were tried with documents.
        const temperature = about && about.task !== "write" ? 0 : state.temperature;
        const request: ChatRequestPayload = {
          model: activeModelId,
          prompt: about?.prompt ?? asked,
          history,
          images,
          audios,
          temperature: tries ? Math.max(temperature, AGAIN_TEMPERATURE) : temperature,
          nCtx: state.contextLength,
          powerMode: state.powerMode,
          enableThink: state.enableThink && !about,
          device: requestDevice(state, target, activeModelId),
        };
        // Qwen3.5 4B thought for 24 s to 6 min about a picture on a CPU, once until there was no
        // room left for an answer, and was no more often right. Later questions send the picture too.
        if (hasImage || history.some((m) => m.images?.length)) request.enableThink = false;
        sent = request;
        let waited = 0;
        if (hasImage && !hasAudio && namesThingsFirst(target, activeModelId, asked)) {
          const started = performance.now();
          // The question with its picture comes first in both, so the picture is read only once.
          const shown = { images: [], history: [...history, { role: "user" as const, content: asked, images }] };
          const seen = await askQuietly({ ...request, ...shown, prompt: NAME_THINGS, temperature: 0, maxTokens: NAME_TOKENS });
          looped = false;
          const names = koreanNames(seen ?? "");
          if (names.length) Object.assign(request, shown, { prompt: withNames(asked, names) });
          waited = Math.round(performance.now() - started);
        }
        const record = replyRecorder({ source: "chat", target, model: activeModelId, device: request.device, contextLength: request.nCtx });
        const answer = (chunk: StreamChunk) => {
          // The user waited for the names too.
          apply(waited && typeof chunk.ttftMs === "number" ? { ...chunk, ttftMs: chunk.ttftMs + waited } : chunk);
          record(chunk);
          if (chunk.done && chunk.error) {
            get().appendLog("orchestrator", `Stream failed: ${chunk.error}`);
            if (chunk.error.startsWith("RUNTIME_MISSING") && get().uiMode === "expert") set({ setupOpen: true });
          } else if (chunk.done) {
            get().appendLog(
              "metrics",
              `Stream finished: engine="${chunk.engineBadge}" ttft=${chunk.ttftMs ?? 0}ms decode=${chunk.decodeTps ?? 0} tok/s prefill=${chunk.promptTps ?? "n/a"} tok/s tokens=${chunk.totalTokens}`,
            );
          }
        };
        if (!stopPressed) await streamChat(target, request, answer);
      }
      const ended = get().turns.find((t) => t.id === assistantId);
      const thought = ended?.reasoning?.trim() || ended?.content.includes("<think>");
      if (ended && thought && !ended.error && !stopPressed && !splitAnswer(ended.content)) {
        // Kept as an error, so that it is still said when the chat is opened again. There is
        // nothing to go on from, so it is not called cut off.
        const error = 'NO_ANSWER: The reply ended while the model was still thinking. Turn off "Thinking (enable_think)" in the Inspector and ask again.';
        set((s) => ({ turns: s.turns.map((t) => (t.id === assistantId ? { ...t, error, truncated: undefined } : t)) }));
      }
      // Once, and only where the model can be shown the picture: a reopened chat has none.
      const reply = get().turns.find((t) => t.id === assistantId);
      if (about && backendMode !== "mock" && !stopPressed && reply && !reply.error && before.some(hasPicture)) {
        const sort = sortsFirst(target, activeModelId);
        const view = chatHistory(sort ? withoutDocumentQuestions(before) : before, false, state.caps?.vision, asked, state.contextLength, activeModelId);
        if (view.some((m) => m.images?.length) && notInDocument(about, splitAnswer(reply.content))) {
          const request: ChatRequestPayload = {
            model: activeModelId,
            prompt: sort ? asked : `${asked}\n\n${pictureOnly(asked)}`,
            history: view,
            images: [],
            audios: [],
            // Whether it can tell from the picture is not left to chance, except when the question
            // is asked again: the same reply would be no use then.
            temperature: tries ? AGAIN_TEMPERATURE : 0,
            nCtx: state.contextLength,
            powerMode: state.powerMode,
            enableThink: false,
            device: requestDevice(state, target, activeModelId),
          };
          // One word is enough of a reply.
          const which = sort ? whichOne(asked, view, about).map((prompt) => ({ ...request, prompt, history: [], temperature: 0, maxTokens: 8 })) : [];
          await lookAtPicture(request, which);
        }
      }
    } catch (err) {
      apply({
        token: "",
        reasoning: "",
        done: true,
        ttftMs: null,
        decodeTps: null,
        promptTps: null,
        engineBadge: "Error",
        totalTokens: 0,
        promptTokens: null,
        cachedTokens: null,
        engineBuild: null,
        truncated: false,
        error: String(err),
      });
      get().appendLog("ipc_channel", `Stream error: ${String(err)}`);
    } finally {
      const reply = get().turns.find((t) => t.id === assistantId);
      if (about && fromPicture) {
        patch({ sources: fromPictureSources(about) });
      } else if (about && reply?.content.trim()) {
        const content = quoteFor(about, splitAnswer(reply.content)) ?? reply.content;
        const found = "hits" in about ? librarySources(about, splitAnswer(content)) : answerSources(about, splitAnswer(content));
        const sources = before.some(hasPicture) ? sourcesBesidePicture(found, asked, splitAnswer(content)) : found;
        set((s) => ({ turns: s.turns.map((t) => (t.id === assistantId ? { ...t, content, sources } : t)) }));
      }
      const final = get().turns.find((t) => t.id === assistantId);
      if (final && sessionId) {
        try {
          await dbSaveMessage({
            id: assistantId,
            sessionId,
            role: "assistant",
            content: packReply(final.content, final.error),
            reasoning: final.reasoning ?? null,
            engineBadge: final.engineBadge ?? null,
            ttftMs: final.ttftMs ?? null,
            decodeTps: final.decodeTps ?? null,
            totalTokens: final.totalTokens ?? null,
            sources: final.sources ? JSON.stringify(final.sources) : null,
          });
          set({ sessions: await dbListSessions() });
        } catch (err) {
          get().appendLog("storage", `Failed to save reply: ${String(err)}`);
        }
      }
      set({ isStreaming: false });
      // After Stop the PC should go quiet, and the efficiency mode saves the work in case no
      // question follows. Stopped while it looked at the picture, the engine has the chat about the
      // picture at hand and may have to read the one about the document again: 14 to 22 s on a CPU.
      if (sent && final?.content.trim() && !final.error && (!stopPressed || stoppedLooking) && sent.powerMode !== "efficiency") {
        // The next question is taken to be about as long as this one.
        const next = about
          ? documentHistory(about, get().turns, get().caps?.vision, sent.nCtx, sent.model)
          : chatHistory(get().turns, false, get().caps?.vision, clean, sent.nCtx, sent.model);
        void readAhead(target, { ...sent, history: next, images: [], audios: [] }).catch((err) =>
          get().appendLog("orchestrator", `Reading ahead failed: ${String(err)}`),
        );
      }
      if (get().ttsEnabled && final && !final.error && final.content.trim()) {
        speak(withoutCitations(splitAnswer(final.content)));
      }
    }
  },

  askAgain: async (bigger, about) => {
    if (get().isStreaming) return null;
    if (about === "nothing") set((s) => ({ document: null, library: false, turns: aboutOther(s.turns, null) }));
    if (about === "document") set((s) => (s.document ? { turns: aboutOther(s.turns, s.document.name) } : {}));
    const { turns, activeModelId, activeModelLane, document } = get();
    const last = lastQuestion(turns);
    // Asked about a document that is gone, the reply would be made up.
    if (!last || (last.document && last.document.name !== document?.name)) return null;
    if (last.library) get().setLibrary(true);
    if (bigger) {
      get().selectModel(bigger);
      // Whether pictures go along depends on what the new model can take.
      await get().refreshCaps();
    }
    await get().sendPrompt(last.turn.content, {
      images: last.turn.images,
      audios: last.turn.audios,
      attachmentLabel: last.turn.attachmentLabel,
      again: true,
    });
    const { turns: now, activeModelId: used } = get();
    if (!bigger || used !== bigger.id || now[now.length - 1]?.content.trim()) return null;
    set({ activeModelId, activeModelLane });
    get().appendLog("registry", `No answer from "${bigger.id}": back to "${activeModelId}"`);
    return stopPressed ? "stopped" : "failed";
  },

  appendLog: (source, message) => {
    queueLog(source, message);
    flushLogs();
  },
}));

useStudioStore.subscribe((s, prev) => {
  if (settingsChanged(s, prev)) saveSettings(s);
});

// Capabilities follow the model that chats will use, so re-resolve when it or its engine changes.
useStudioStore.subscribe((s, prev) => {
  if (
    s.activeModelId !== prev.activeModelId ||
    s.target !== prev.target ||
    s.loadedModelId !== prev.loadedModelId ||
    s.backendMode !== prev.backendMode
  ) {
    void s.refreshCaps();
  }
});
