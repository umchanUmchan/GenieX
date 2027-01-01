import { create } from "zustand";
import {
  aihubCatalog,
  aihubDefaultChipset,
  aihubInstall,
  aihubPerf,
  aihubSetup,
  aihubStatus,
  geniexImportBundle,
  geniexPull,
  geniexRemove,
  ggufConvert,
  libraryModelDownload,
  libraryModelRemove,
  licenseConsentGet,
  licenseConsentSave,
  loadModel,
  storeCancelTransfer,
  storeDownloadGguf,
  storeImportGguf,
  storeRemoveGguf,
  storeSnapshot,
} from "../lib/tauri";
import { requestDevice } from "../lib/device";
import { convertProblem, type Quant } from "../lib/ggufConvert";
import { licenseFor } from "../lib/license";
import { entryView, progressPercent } from "../lib/storeLogic";
import type {
  AiHubCatalog,
  BridgeStatus,
  CatalogEntry,
  ChatRequestPayload,
  GgufConvertResult,
  InstallProgress,
  PerfRow,
  StoreSnapshot,
} from "../types/studio";
import { useStudioStore } from "./useStudioStore";

export interface TransferState {
  /** Which card/panel owns it (`<entry id>|<quant>`, `import:gguf`, `bridge:setup`, ...). */
  key: string;
  label: string;
  stage: string;
  pct: number | null;
  message: string;
}

export interface Notice {
  ok: boolean;
  text: string;
  /** Known outcomes, so the beginner screen can word them itself. */
  code?: "downloaded" | "cancelled" | "declined" | "removed" | "busy";
}

/** A pending license question: the install waits until the user answers. */
export interface ConsentRequest {
  entry: CatalogEntry;
  resolve: (accepted: boolean) => void;
}

/** Finds text by its meaning in "내 문서". It is not one to chat with, so the store does not list it. */
export const SEARCH_MODEL: CatalogEntry = {
  id: "search:embeddinggemma-300m",
  name: "EmbeddingGemma 300M",
  publisher: "Google",
  source: "hf-gguf",
  kind: "llm",
  repo: "ggml-org/embeddinggemma-300M-qat-q4_0-GGUF",
  paramsB: 0.3,
  capabilities: [],
  note: "",
};

interface PerfState {
  loading: boolean;
  rows?: PerfRow[];
  error?: string;
}

interface ModelStoreState {
  snapshot: StoreSnapshot | null;
  snapshotError: string | null;
  transfer: TransferState | null;
  notice: Notice | null;
  loadingKey: string | null;
  bridge: BridgeStatus | null;
  hubCatalog: AiHubCatalog | null;
  hubLoading: boolean;
  chipset: string;
  perf: Record<string, PerfState>;
  consent: ConsentRequest | null;

  /** Resolves true when the user has agreed (now or earlier) to this model's license. */
  ensureConsent: (entry: CatalogEntry) => Promise<boolean>;
  answerConsent: (accepted: boolean) => void;
  refresh: () => Promise<void>;
  refreshBridge: () => Promise<void>;
  setChipset: (chipset: string) => void;
  dismissNotice: () => void;
  cancelTransfer: () => Promise<void>;

  obtain: (entry: CatalogEntry, quant: string) => Promise<void>;
  remove: (entry: CatalogEntry, quant: string) => Promise<void>;
  obtainSearchModel: () => Promise<void>;
  removeSearchModel: () => Promise<void>;
  load: (entry: CatalogEntry, quant: string) => Promise<void>;
  /** Loads any installed model by its runnable id (imported GGUFs, local bundles). */
  loadId: (modelId: string, label: string, key: string) => Promise<void>;
  removeRaw: (kind: "gguf" | "geniex", id: string, label: string) => Promise<void>;
  importGguf: (path: string) => Promise<void>;
  importBundle: (path: string, name: string, modelType: "llm" | "vlm" | null) => Promise<void>;
  /** Turns a fine-tuned model folder into a GGUF. Resolves to the new model, or nothing when it failed. */
  convertGguf: (path: string, name: string, quant: Quant) => Promise<GgufConvertResult | undefined>;

  setupBridge: () => Promise<void>;
  loadHubCatalog: () => Promise<void>;
  loadPerf: (entry: CatalogEntry) => Promise<void>;
  installBundle: (entry: CatalogEntry, precision: string | null) => Promise<void>;
}

const errText = (err: unknown) => String(err).replace(/^Error: /, "");
const log = (source: string, message: string) => useStudioStore.getState().appendLog(source, message);

export const useModelStore = create<ModelStoreState>((set, get) => {
  /** Runs one transfer at a time, mirroring its progress into `transfer`. */
  async function runTransfer<T>(
    key: string,
    label: string,
    task: (onProgress: (p: InstallProgress) => void) => Promise<T>,
  ): Promise<T | undefined> {
    if (get().transfer) {
      set({ notice: { ok: false, code: "busy", text: "Another download or install is already running." } });
      return undefined;
    }
    set({ transfer: { key, label, stage: "resolve", pct: null, message: "Starting", }, notice: null });
    try {
      const result = await task((p) =>
        set((s) =>
          s.transfer
            ? { transfer: { ...s.transfer, stage: p.stage, pct: progressPercent(p), message: p.message } }
            : s,
        ),
      );
      return result;
    } catch (err) {
      const text = errText(err);
      if (text === "cancelled") {
        set({ notice: { ok: true, code: "cancelled", text: `${label}: cancelled` } });
      } else {
        set({ notice: { ok: false, text } });
        log("store", `${label} failed: ${text}`);
      }
      return undefined;
    } finally {
      set({ transfer: null });
      await get().refresh();
      void useStudioStore.getState().refreshCatalog();
    }
  }

  // The user's chipset choice outlives leaving the store; detection only sets the default.
  let chipsetPicked = false;

  return {
    snapshot: null,
    snapshotError: null,
    transfer: null,
    notice: null,
    loadingKey: null,
    bridge: null,
    hubCatalog: null,
    hubLoading: false,
    chipset: "qualcomm-snapdragon-x-elite",
    perf: {},
    consent: null,

    ensureConsent: async (entry) => {
      try {
        if (await licenseConsentGet(entry.id)) return true;
      } catch (err) {
        log("license", `Could not read the consent record: ${errText(err)}`);
      }
      // A second question while one is open would orphan the first promise: decline it.
      get().consent?.resolve(false);
      return new Promise<boolean>((resolve) => {
        set({
          consent: {
            entry,
            resolve: (accepted) => {
              set({ consent: null });
              if (!accepted) return resolve(false);
              licenseConsentSave(entry.id, licenseFor(entry).name ?? "see model card")
                .catch((err) => log("license", `Could not save the consent: ${errText(err)}`))
                .finally(() => resolve(true));
            },
          },
        });
      });
    },

    answerConsent: (accepted) => get().consent?.resolve(accepted),

    refresh: async () => {
      try {
        set({ snapshot: await storeSnapshot(), snapshotError: null });
      } catch (err) {
        set({ snapshotError: errText(err) });
      }
    },

    refreshBridge: async () => {
      try {
        set({ bridge: await aihubStatus() });
        const cpu = useStudioStore.getState().hardware?.cpuBrand;
        if (cpu) {
          const chipset = await aihubDefaultChipset(cpu);
          if (!chipsetPicked) set({ chipset });
        }
      } catch (err) {
        log("aihub", `Status failed: ${errText(err)}`);
      }
    },

    setChipset: (chipset) => {
      chipsetPicked = true;
      set({ chipset });
    },
    dismissNotice: () => set({ notice: null }),
    cancelTransfer: async () => {
      await storeCancelTransfer();
    },

    obtain: async (entry, quant) => {
      const snap = get().snapshot;
      if (!snap) return;
      const view = entryView(entry, snap, useStudioStore.getState().target, quant);
      const key = `${entry.id}|${quant}`;
      if ((view.action === "pull" || view.action === "download") && !(await get().ensureConsent(entry))) {
        set({ notice: { ok: false, code: "declined", text: `Not downloaded: the license of ${entry.name} was not accepted.` } });
        return;
      }
      if (view.action === "pull") {
        const name = entry.source === "aihub" ? entry.pullName! : entry.repo!;
        const precision = entry.source === "aihub" ? null : quant;
        const done = await runTransfer(key, `Pull ${entry.name}`, async (onProgress) => {
          await geniexPull(name, precision, onProgress);
          return true;
        });
        if (done) set({ notice: { ok: true, code: "downloaded", text: `${entry.name} was pulled into the GenieX cache.` } });
      } else if (view.action === "download" && entry.repo) {
        const id = await runTransfer(key, `Download ${entry.name} ${quant}`, (onProgress) =>
          storeDownloadGguf(entry.repo!, quant, entry.mmproj === true, onProgress),
        );
        if (id) set({ notice: { ok: true, code: "downloaded", text: `${entry.name} ${quant} downloaded and verified (SHA256).` } });
      } else {
        set({ notice: { ok: false, text: view.blocker ?? "This model cannot be installed here." } });
      }
    },

    obtainSearchModel: async () => {
      if (!(await get().ensureConsent(SEARCH_MODEL))) {
        set({ notice: { ok: false, code: "declined", text: `Not downloaded: the license of ${SEARCH_MODEL.name} was not accepted.` } });
        return;
      }
      await runTransfer(SEARCH_MODEL.id, `Download ${SEARCH_MODEL.name}`, libraryModelDownload);
    },

    removeSearchModel: async () => {
      try {
        await libraryModelRemove();
        set({ notice: { ok: true, code: "removed", text: `${SEARCH_MODEL.name} removed.` } });
      } catch (err) {
        set({ notice: { ok: false, text: errText(err) } });
      }
    },

    remove: async (entry, quant) => {
      const snap = get().snapshot;
      if (!snap) return;
      const view = entryView(entry, snap, useStudioStore.getState().target, quant);
      try {
        if (view.action === "pull") {
          await geniexRemove(view.installedName ?? (entry.source === "aihub" ? entry.pullName! : `${entry.repo}:${quant}`));
        } else {
          const id = entry.installedQuants?.find((q) => q.quant === quant)?.id;
          if (!id) return;
          await storeRemoveGguf(id);
        }
        if (useStudioStore.getState().loadedModelId === view.modelId) {
          useStudioStore.setState({ loadedModelId: null });
        }
        set({ notice: { ok: true, text: `${entry.name}${entry.source === "hf-gguf" ? ` ${quant}` : ""} removed.` } });
      } catch (err) {
        set({ notice: { ok: false, text: errText(err) } });
      }
      await get().refresh();
      void useStudioStore.getState().refreshCatalog();
    },

    load: async (entry, quant) => {
      const snap = get().snapshot;
      if (!snap) return;
      const view = entryView(entry, snap, useStudioStore.getState().target, quant);
      if (!view.modelId) {
        set({ notice: { ok: false, text: view.blocker ?? "This model is not installed yet." } });
        return;
      }
      await get().loadId(view.modelId, entry.name, `${entry.id}|${quant}`);
    },

    loadId: async (modelId, label, key) => {
      const studio = useStudioStore.getState();
      const lane = studio.target === "wos" ? "GenieX Local" : "x64 Compat";
      if (studio.target === "remote") {
        set({ notice: { ok: false, text: "The remote host manages its own models. Switch the target to x64 or GenieX Local." } });
        return;
      }
      if (studio.backendMode === "mock") {
        useStudioStore.setState({ activeModelId: modelId, activeModelLane: lane, loadedModelId: modelId });
        set({ notice: { ok: true, text: `${label} selected (mock backend).` } });
        return;
      }
      const request: ChatRequestPayload = {
        model: modelId,
        prompt: "",
        history: [],
        images: [],
        temperature: studio.temperature,
        nCtx: studio.contextLength,
        powerMode: studio.powerMode,
        enableThink: studio.enableThink,
        device: requestDevice(studio, studio.target, modelId),
      };
      set({ loadingKey: key, notice: null });
      log("store", `Loading ${modelId} on ${studio.target}`);
      try {
        const info = await loadModel(studio.target, request);
        // If the target or mode changed meanwhile, this model id belongs to the old one.
        const now = useStudioStore.getState();
        if (now.target === studio.target && now.backendMode === studio.backendMode) {
          useStudioStore.setState({ activeModelId: modelId, activeModelLane: lane, loadedModelId: modelId });
        }
        set({ notice: { ok: true, text: `${label} is ready (${info.badge}, ${(info.loadMs / 1000).toFixed(1)} s).` } });
        log("store", `Loaded ${modelId} in ${info.loadMs} ms`);
      } catch (err) {
        set({ notice: { ok: false, text: errText(err) } });
        log("store", `Load failed: ${errText(err)}`);
      } finally {
        set({ loadingKey: null });
      }
    },

    removeRaw: async (kind, id, label) => {
      try {
        if (kind === "gguf") await storeRemoveGguf(id);
        else await geniexRemove(id);
        if (useStudioStore.getState().loadedModelId === id) useStudioStore.setState({ loadedModelId: null });
        set({ notice: { ok: true, code: "removed", text: `${label} removed.` } });
      } catch (err) {
        set({ notice: { ok: false, text: errText(err) } });
      }
      await get().refresh();
      void useStudioStore.getState().refreshCatalog();
    },

    importGguf: async (path) => {
      const id = await runTransfer("import:gguf", "Import GGUF", async () => storeImportGguf(path));
      if (id) set({ notice: { ok: true, text: `Imported as ${id}` } });
    },

    importBundle: async (path, name, modelType) => {
      const result = await runTransfer("import:bundle", "Import bundle", (onProgress) =>
        geniexImportBundle(path, name.trim() === "" ? null : name.trim(), modelType, onProgress),
      );
      if (result) set({ notice: { ok: true, text: `Bundle imported as ${result}.` } });
    },

    convertGguf: async (path, name, quant) => {
      const ko = useStudioStore.getState().language === "ko";
      const result = await runTransfer("convert:gguf", ko ? "GGUF로 바꾸기" : "Convert to GGUF", async (onProgress) => {
        try {
          return await ggufConvert(path, name, quant, onProgress);
        } catch (err) {
          throw new Error(convertProblem(errText(err), ko));
        }
      });
      if (!result) return undefined;
      const noPictures = ko
        ? " 사진 보는 부분은 바꾸지 못해 글로만 대화할 수 있습니다."
        : " The part that looks at pictures could not be converted, so it only chats in text.";
      set({
        notice: {
          ok: true,
          text: (ko ? `GGUF를 만들었습니다: ${result.label}.` : `${result.label} is ready.`) + (result.picturePartFailed ? noPictures : ""),
        },
      });
      return result;
    },

    setupBridge: async () => {
      const done = await runTransfer("bridge:setup", "Install AI Hub bridge", async (onProgress) => {
        await aihubSetup(onProgress);
        return true;
      });
      await get().refreshBridge();
      if (done) {
        set({ notice: { ok: true, text: "AI Hub bridge installed." } });
        await get().loadHubCatalog();
      }
    },

    loadHubCatalog: async () => {
      set({ hubLoading: true });
      try {
        set({ hubCatalog: await aihubCatalog() });
      } catch (err) {
        set({ hubCatalog: null, notice: { ok: false, text: errText(err) } });
      } finally {
        set({ hubLoading: false });
      }
    },

    loadPerf: async (entry) => {
      const id = entry.aihubId;
      if (!id) return;
      const key = `${id}|${get().chipset}`;
      set((s) => ({ perf: { ...s.perf, [key]: { loading: true } } }));
      try {
        const rows = await aihubPerf(id, get().chipset);
        set((s) => ({ perf: { ...s.perf, [key]: { loading: false, rows } } }));
      } catch (err) {
        set((s) => ({ perf: { ...s.perf, [key]: { loading: false, error: errText(err) } } }));
      }
    },

    installBundle: async (entry, precision) => {
      if (!entry.aihubId) return;
      if (!(await get().ensureConsent(entry))) {
        set({ notice: { ok: false, text: `Not downloaded: the license of ${entry.name} was not accepted.` } });
        return;
      }
      const result = await runTransfer(`${entry.id}|bundle`, `Download ${entry.name} bundle`, (onProgress) =>
        aihubInstall(entry.aihubId!, get().chipset, precision, onProgress),
      );
      if (result) {
        set({
          notice: {
            ok: true,
            text: result.importedAs
              ? `${entry.name} imported as ${result.importedAs}.`
              : `${entry.name} bundle saved to ${result.bundlePath}. Copy it to a Snapdragon device and use Import Local Bundle.`,
          },
        });
      }
    },
  };
});
