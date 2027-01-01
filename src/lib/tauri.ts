import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import catalogJson from "../../src-tauri/models.catalog.json";
import type {
  AdvancedOptions,
  AdvancedView,
  AiHubCatalog,
  BenchCell,
  BenchStatus,
  CloudDevice,
  DocContent,
  DocErrorCode,
  CloudJob,
  CloudJobDetail,
  CloudStatus,
  ConvertRequest,
  Downloaded,
  FolderProblem,
  LibraryFound,
  LibraryStatus,
  LicenseConsent,
  TokenStatus,
  MatrixRow,
  RunRow,
  TelemetrySample,
  UsageTotals,
  AiHubInstallResult,
  BridgeStatus,
  CatalogEntry,
  ChatRequestPayload,
  ComputeDevice,
  HardwareInfo,
  GgufConvertResult,
  GgufToolStatus,
  InstallProgress,
  SourceModel,
  LoadInfo,
  MessageRow,
  ModelCaps,
  ModelInspection,
  ModelCatalogEntry,
  RemoteInfo,
  RuntimeStatus,
  PerfRow,
  Screenshot,
  SttStatus,
  SessionRow,
  SubmittedJobs,
  StoreSnapshot,
  StreamChunk,
  TargetMode,
  UpdateInfo,
  WordBlock,
  EngineVersions,
} from "../types/studio";

const BROWSER_FALLBACK_HW: HardwareInfo = {
  osName: "Windows (Browser Preview)",
  osVersion: "11",
  arch: "x86_64",
  isWosArm64: false,
  cpuBrand: "Browser Preview Mode (Run via pnpm tauri dev for live DXCore)",
  osRelease: null,
  pcModel: null,
  biosVersion: null,
  physicalCores: 8,
  logicalCores: 16,
  cpuMhz: null,
  cpuFeatures: [],
  totalRamGb: 31.7,
  usedRamGb: 10.2,
  adapters: [
    {
      name: "Preview Virtual Adapter",
      kind: "GPU",
      isHardware: true,
      supportsCompute: true,
      supportsGraphics: true,
      isDiscreteGpu: false,
      isIntegratedGpu: false,
    },
  ],
  geniexDetected: false,
  geniexPath: null,
  x64RuntimeDir: "%LOCALAPPDATA%\\GenieXStudio\\runtimes",
  x64RuntimeReady: false,
};

const BROWSER_FALLBACK_MODELS: ModelCatalogEntry[] = [
  {
    id: "ai-hub-models/Qwen2.5-VL-7B-Instruct",
    displayName: "Qwen 2.5 VL 7B Instruct",
    category: "aihub",
    lane: "QAIRT NPU",
    capabilities: ["Text", "Vision", "STT-Assisted"],
    estRamGb: 5.4,
    installed: true,
  },
  {
    id: "Qwen/Qwen3-4B-GGUF",
    displayName: "Qwen 3 4B (Shared GGUF)",
    category: "gguf",
    lane: "Shared GGUF",
    capabilities: ["WoS HTP", "x64 Vulkan", "Text"],
    estRamGb: 2.9,
    installed: true,
  },
];

const BROWSER_FALLBACK_STATUS: RuntimeStatus = {
  x64: { ready: false, runtimeDir: BROWSER_FALLBACK_HW.x64RuntimeDir, modelsDir: "", ggufs: [] },
  geniex: { detected: false, path: null, serving: false },
  remote: { connected: false, baseUrl: null, authenticated: false },
  remoteHost: { active: false, port: null, pin: null, addresses: [] },
};

const NEEDS_TAURI = "This action needs the desktop app (run pnpm tauri dev).";

export async function fetchHardwareInfo(): Promise<HardwareInfo> {
  if (!isTauri()) return BROWSER_FALLBACK_HW;
  return invoke<HardwareInfo>("get_hardware_info");
}

export async function fetchModelCatalog(): Promise<ModelCatalogEntry[]> {
  if (!isTauri()) return BROWSER_FALLBACK_MODELS;
  return invoke<ModelCatalogEntry[]>("list_models");
}

/** Runtime log lines emitted by Rust (llama-server / geniex stdout+stderr, setup steps). */
export async function listenRuntimeLog(
  handler: (source: string, message: string) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen<{ source: string; message: string }>("runtime-log", (e) =>
    handler(e.payload.source, e.payload.message),
  );
}

// ---- chat ---------------------------------------------------------------------

/** M0 simulator (also the browser-preview fallback). */
export async function streamMockChat(
  params: {
    target: string;
    modelId: string;
    prompt: string;
    hasImage: boolean;
    hasAudio: boolean;
  },
  onChunk: (chunk: StreamChunk) => void,
): Promise<void> {
  if (!isTauri()) {
    const text = `[Browser Preview] "${params.prompt}" — run "pnpm tauri dev" to stream via Rust IPC Channel.`;
    const words = text.split(" ");
    const base = { reasoning: "", promptTps: null, error: null, truncated: false, promptTokens: null, cachedTokens: null, engineBuild: null, engineBadge: "Browser Preview Mock" };
    for (let i = 0; i < words.length; i++) {
      await new Promise((r) => setTimeout(r, 30));
      onChunk({
        ...base,
        token: (i === 0 ? "" : " ") + words[i],
        done: false,
        ttftMs: 120,
        decodeTps: 42.5,
        totalTokens: i + 1,
      });
    }
    onChunk({ ...base, token: "", done: true, ttftMs: 120, decodeTps: 42.5, totalTokens: words.length });
    return;
  }

  const channel = new Channel<StreamChunk>();
  channel.onmessage = onChunk;

  await invoke("stream_chat_mock", {
    target: params.target,
    modelId: params.modelId,
    prompt: params.prompt,
    hasImage: params.hasImage,
    hasAudio: params.hasAudio,
    onChunk: channel,
  });
}

/** Real inference through the Rust orchestrator (errors arrive as a terminal chunk). */
export async function streamChat(
  target: TargetMode,
  request: ChatRequestPayload,
  onChunk: (chunk: StreamChunk) => void,
): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<StreamChunk>();
  channel.onmessage = onChunk;
  await invoke("stream_chat", { target, request, onChunk: channel });
}

/** Lets the engine read `request.history` now, so that the next question is answered sooner. */
export async function readAhead(target: TargetMode, request: ChatRequestPayload): Promise<void> {
  if (isTauri()) await invoke("read_ahead", { target, request });
}

export async function cancelChat(): Promise<void> {
  if (isTauri()) await invoke("cancel_chat");
}

// ---- runtime setup ----------------------------------------------------------

export async function fetchRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauri()) return BROWSER_FALLBACK_STATUS;
  return invoke<RuntimeStatus>("runtime_status");
}

export async function importX64Zip(path: string): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("x64_import_zip", { path });
}

export async function downloadX64Runtime(
  onProgress: (p: InstallProgress) => void,
): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return invoke<string>("x64_download_runtime", { onProgress: channel });
}

/** The newer app version, or null when this one is the latest. */
export async function updateCheck(): Promise<UpdateInfo | null> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<UpdateInfo | null>("update_check");
}

/** Downloads and installs the version found by `updateCheck`; the app closes when it works. */
export async function updateInstall(onProgress: (p: InstallProgress) => void): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  await invoke("update_install", { onProgress: channel });
}

/** Installed and newest versions of the GenieX CLI and the AI Hub package. */
export async function engineVersions(): Promise<EngineVersions> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<EngineVersions>("engine_versions");
}

/** Runs the official `geniex update`; resolves to the installed version. */
export async function geniexUpdate(onProgress: (p: InstallProgress) => void): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return invoke<string>("geniex_update", { onProgress: channel });
}

export async function appVersion(): Promise<string> {
  return isTauri() ? getVersion() : "";
}

export async function openModelsDir(): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("open_models_dir");
}

export async function remoteConnect(url: string, pin: string): Promise<RemoteInfo> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<RemoteInfo>("remote_connect", { url, pin });
}

export async function remoteDisconnect(): Promise<void> {
  if (isTauri()) await invoke("remote_disconnect");
}

export async function remoteHostStart(port?: number): Promise<RuntimeStatus["remoteHost"]> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke("remote_host_start", { port: port ?? null });
}

export async function remoteHostStop(): Promise<void> {
  if (isTauri()) await invoke("remote_host_stop");
}

// ---- persistence ----------------------------------------------------------------

export async function dbListSessions(): Promise<SessionRow[]> {
  if (!isTauri()) return [];
  return invoke<SessionRow[]>("db_list_sessions");
}

export async function dbCreateSession(
  id: string,
  title: string,
  modelId: string,
  target: string,
): Promise<void> {
  if (isTauri()) await invoke("db_create_session", { id, title, modelId, target });
}

export async function dbRenameSession(id: string, title: string): Promise<void> {
  if (isTauri()) await invoke("db_rename_session", { id, title });
}

export async function dbDeleteSession(id: string): Promise<void> {
  if (isTauri()) await invoke("db_delete_session", { id });
}

export async function dbLoadMessages(sessionId: string): Promise<MessageRow[]> {
  if (!isTauri()) return [];
  return invoke<MessageRow[]>("db_load_messages", { sessionId });
}

export async function dbSaveMessage(message: MessageRow): Promise<void> {
  if (isTauri()) await invoke("db_save_message", { message });
}

// ---- document attachments ---------------------------------------------------------

export interface DocReadResult {
  document: DocContent | null;
  error: DocErrorCode | null;
}

/** File picker for documents; null when it was closed without a choice. */
export async function documentPick(title: string, filter: string): Promise<{ name: string; path: string } | null> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke("document_pick", { title, filter });
}

export async function documentReadPath(path: string, password?: string): Promise<DocReadResult> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke("document_read_path", { path, password: password || null });
}

export async function documentReadBytes(data: ArrayBuffer, password?: string): Promise<DocReadResult> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const headers = { "x-password": new TextEncoder().encode(password ?? "").join(",") };
  return invoke("document_read_bytes", new Uint8Array(data), { headers });
}

export async function documentOpen(path: string): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("document_open", { path });
}

/** Saves formatted text as a Word file; null when the dialog was closed. */
export async function documentSaveWord(name: string, blocks: WordBlock[], note: string | null): Promise<string | null> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string | null>("document_save_word", { name, blocks, note });
}

// ---- "내 문서" ----------------------------------------------------------------------

const NO_LIBRARY: LibraryStatus = {
  folders: [],
  problemCount: 0,
  problems: [],
  bytes: 0,
  meaning: "noModel",
  engineToo: false,
  secondsLeft: null,
  tooMany: false,
  maxFiles: 0,
  reading: false,
};

/** With `look` the folders are looked at again for new and changed files. */
export async function libraryStatus(look: boolean): Promise<LibraryStatus> {
  if (!isTauri()) return NO_LIBRARY;
  return invoke<LibraryStatus>("library_status", { look });
}

/** Asks for a folder with a dialog; `path` is null when it was closed without a choice. */
export async function libraryAddFolder(title: string): Promise<{ path: string | null; problem: FolderProblem | null }> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke("library_add_folder", { title });
}

export async function libraryRemoveFolder(id: number): Promise<void> {
  await invoke("library_remove_folder", { id });
}

export async function libraryPauseFolder(id: number, paused: boolean): Promise<void> {
  await invoke("library_pause_folder", { id, paused });
}

export async function libraryClear(): Promise<void> {
  await invoke("library_clear");
}

/** Tries the files, and the search model, that failed once more. */
export async function libraryRetry(): Promise<void> {
  await invoke("library_retry");
}

export async function libraryUseBattery(): Promise<void> {
  await invoke("library_use_battery");
}

export async function librarySearch(query: {
  question: string;
  /** What to look for in it, without words such as "문서에서 찾아 줘". */
  words: string;
  /** The same of the question before it. */
  before: string;
  /** Only this file. */
  path: string | null;
  limit: number;
}): Promise<LibraryFound> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<LibraryFound>("library_search", { query });
}

export async function libraryModelDownload(onProgress: (p: InstallProgress) => void): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("library_model_download", { onProgress: channelFor(onProgress) });
}

export async function libraryModelRemove(): Promise<void> {
  await invoke("library_model_remove");
}

// ---- M2: AI Hub & Model Store ----------------------------------------------------

function channelFor(onProgress: (p: InstallProgress) => void): Channel<InstallProgress> {
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return channel;
}

export async function storeSnapshot(): Promise<StoreSnapshot> {
  if (!isTauri()) {
    return {
      catalog: { schema: catalogJson.schema, entries: catalogJson.entries as CatalogEntry[] },
      platform: "x64",
      modelsDir: "%LOCALAPPDATA%\\GenieXStudio\\models",
      ggufs: [],
      geniexFound: false,
      geniexModels: null,
      geniexError: null,
    };
  }
  return invoke<StoreSnapshot>("store_snapshot");
}

export async function storeCancelTransfer(): Promise<void> {
  if (isTauri()) await invoke("store_cancel_transfer");
}

export async function storeDownloadGguf(
  repo: string,
  quant: string,
  mmproj: boolean,
  onProgress: (p: InstallProgress) => void,
): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("store_download_gguf", { repo, quant, mmproj, onProgress: channelFor(onProgress) });
}

export async function storeImportGguf(path: string): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("store_import_gguf", { path });
}

export async function ggufToolStatus(): Promise<GgufToolStatus> {
  return isTauri() ? invoke<GgufToolStatus>("gguf_tool_status") : { ready: false, onDisk: false };
}

/** Deletes the app's own Python and the converter; models stay. */
export async function ggufToolRemove(): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("gguf_tool_remove");
}

export async function ggufInspect(path: string): Promise<SourceModel> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<SourceModel>("gguf_inspect", { path });
}

export async function ggufConvert(
  path: string,
  name: string,
  quant: string,
  onProgress: (p: InstallProgress) => void,
): Promise<GgufConvertResult> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<GgufConvertResult>("gguf_convert", { path, name, quant, onProgress: channelFor(onProgress) });
}

export async function storeRemoveGguf(id: string): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("store_remove_gguf", { id });
}

export async function geniexPull(
  name: string,
  precision: string | null,
  onProgress: (p: InstallProgress) => void,
): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("geniex_pull", { name, precision, onProgress: channelFor(onProgress) });
}

export async function geniexImportBundle(
  path: string,
  name: string | null,
  modelType: "llm" | "vlm" | null,
  onProgress: (p: InstallProgress) => void,
): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("geniex_import_bundle", { path, name, modelType, onProgress: channelFor(onProgress) });
}

export async function geniexRemove(name: string): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("geniex_remove", { name });
}

export async function aihubDefaultChipset(cpuBrand: string): Promise<string> {
  if (!isTauri()) return "qualcomm-snapdragon-x-elite";
  return invoke<string>("aihub_default_chipset", { cpuBrand });
}

export async function aihubStatus(): Promise<BridgeStatus> {
  if (!isTauri()) {
    return { pythonFound: false, pythonVersion: null, venvReady: false, cliReady: false, pyenvDir: "" };
  }
  return invoke<BridgeStatus>("aihub_status");
}

export async function aihubSetup(onProgress: (p: InstallProgress) => void): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("aihub_setup", { onProgress: channelFor(onProgress) });
}

export async function aihubCatalog(): Promise<AiHubCatalog> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<AiHubCatalog>("aihub_catalog");
}

export async function aihubPerf(model: string, chipset: string): Promise<PerfRow[]> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<PerfRow[]>("aihub_perf", { model, chipset });
}

export async function aihubInstall(
  model: string,
  chipset: string,
  precision: string | null,
  onProgress: (p: InstallProgress) => void,
): Promise<AiHubInstallResult> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<AiHubInstallResult>("aihub_install", { model, chipset, precision, onProgress: channelFor(onProgress) });
}

export async function openLicenseUrl(url: string): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("open_license_url", { url });
}

export async function openBundlesDir(): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("open_bundles_dir");
}

export async function pickPath(
  mode: "file" | "folder",
  title: string,
  extensions: string[] = [],
): Promise<string | null> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string | null>("pick_path", { mode, title, extensions });
}

export async function loadModel(target: TargetMode, request: ChatRequestPayload): Promise<LoadInfo> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<LoadInfo>("load_model", { target, request });
}

// ---- M3: multimodal pipeline ----------------------------------------------------

export async function modelCapabilities(target: TargetMode, model: string): Promise<ModelCaps> {
  if (!isTauri()) return { vision: null, audio: null, reason: "browser preview" };
  return invoke<ModelCaps>("model_capabilities", { target, model });
}

export async function sttStatus(): Promise<SttStatus> {
  if (!isTauri()) {
    return { runtimeFound: false, runtimeDir: "", modelsDir: "", models: [], ready: false };
  }
  return invoke<SttStatus>("stt_status");
}

export async function sttDownloadRuntime(onProgress: (p: InstallProgress) => void): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return invoke<string>("stt_download_runtime", { onProgress: channel });
}

export async function sttImportZip(path: string): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("stt_import_zip", { path });
}

export async function sttDownloadModel(
  name: string,
  onProgress: (p: InstallProgress) => void,
): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return invoke<string>("stt_download_model", { name, onProgress: channel });
}

export async function sttTranscribe(audio: string, language = "auto"): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("stt_transcribe", { audio, language });
}

export async function captureScreen(): Promise<Screenshot> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<Screenshot>("capture_screen");
}

// ---- M4: telemetry / arena / bench / advanced ---------------------------------------

export async function telemetrySample(target: TargetMode): Promise<TelemetrySample> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<TelemetrySample>("telemetry_sample", { target });
}

export async function usageTotals(): Promise<UsageTotals> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<UsageTotals>("usage_totals");
}

export async function runSave(run: RunRow): Promise<void> {
  if (isTauri()) await invoke("run_save", { run });
}

export async function runList(kind: RunRow["kind"], limit = 50): Promise<RunRow[]> {
  if (!isTauri()) return [];
  return invoke<RunRow[]>("run_list", { kind, limit });
}

export async function runDelete(id: string): Promise<void> {
  if (isTauri()) await invoke("run_delete", { id });
}

/** Saves a report where the user picks; resolves to the path, or null if they cancelled. */
export async function saveTextFile(suggestedName: string, contents: string): Promise<string | null> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string | null>("save_text_file", { suggestedName, contents });
}

export async function benchStatus(): Promise<BenchStatus> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<BenchStatus>("bench_status");
}

export async function benchRunLlama(
  model: string,
  nPrompt: number,
  nGen: number,
  reps: number,
  device: ComputeDevice,
): Promise<BenchCell[]> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<BenchCell[]>("bench_run_llama", { model, nPrompt, nGen, reps, device });
}

export async function benchRunGeniex(rows: MatrixRow[], extraArgs?: string[]): Promise<BenchCell[]> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<BenchCell[]>("bench_run_geniex", { rows, extraArgs });
}

export async function benchDownloadGeniex(onProgress: (p: InstallProgress) => void): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  const channel = new Channel<InstallProgress>();
  channel.onmessage = onProgress;
  return invoke<string>("bench_download_geniex", { onProgress: channel });
}

export async function benchImportGeniexZip(path: string): Promise<string> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<string>("bench_import_geniex_zip", { path });
}

export async function advancedGet(): Promise<AdvancedView> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<AdvancedView>("advanced_get");
}

export async function advancedSet(options: AdvancedOptions): Promise<AdvancedView> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<AdvancedView>("advanced_set", { options });
}

// ---- M5: AI Hub cloud bridge --------------------------------------------------------

export async function aihubTokenStatus(): Promise<TokenStatus> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<TokenStatus>("aihub_token_status");
}

export async function aihubTokenSave(token: string): Promise<TokenStatus> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<TokenStatus>("aihub_token_save", { token });
}

export async function aihubTokenClear(): Promise<TokenStatus> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<TokenStatus>("aihub_token_clear");
}

/** Opens the AI Hub account page, where the API token is, in the user's browser. */
export async function openAihubAccount(): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("open_aihub_account");
}

export async function aihubCloudStatus(): Promise<CloudStatus> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<CloudStatus>("aihub_cloud_status");
}

export async function aihubCloudSetup(onProgress: (p: InstallProgress) => void): Promise<void> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  await invoke("aihub_cloud_setup", { onProgress: channelFor(onProgress) });
}

export async function aihubCloudCheck(): Promise<number> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<number>("aihub_cloud_check");
}

export async function aihubJobs(limit = 50): Promise<CloudJob[]> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<CloudJob[]>("aihub_jobs", { limit });
}

export async function aihubJobDownload(jobId: string, onProgress: (p: InstallProgress) => void): Promise<Downloaded> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<Downloaded>("aihub_job_download", { jobId, onProgress: channelFor(onProgress) });
}

export async function aihubJobDetail(jobId: string): Promise<CloudJobDetail> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<CloudJobDetail>("aihub_job_detail", { jobId });
}

export async function aihubDevices(): Promise<CloudDevice[]> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<CloudDevice[]>("aihub_devices");
}

/** Reads a model file on this PC; nothing is uploaded. */
export async function aihubModelInspect(path: string): Promise<ModelInspection> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<ModelInspection>("aihub_model_inspect", { path });
}

/** Uploads the model to the user's AI Hub account and queues its jobs. */
export async function aihubConvert(request: ConvertRequest, onProgress: (p: InstallProgress) => void): Promise<SubmittedJobs> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<SubmittedJobs>("aihub_convert", { request, onProgress: channelFor(onProgress) });
}

export async function aihubLink(jobIds: string[], name: string, onProgress: (p: InstallProgress) => void): Promise<SubmittedJobs> {
  if (!isTauri()) throw new Error(NEEDS_TAURI);
  return invoke<SubmittedJobs>("aihub_link", { request: { jobIds, name }, onProgress: channelFor(onProgress) });
}

// ---- M5: model license consent -----------------------------------------------------------

export async function licenseConsentGet(modelId: string): Promise<LicenseConsent | null> {
  if (!isTauri()) return null;
  return invoke<LicenseConsent | null>("license_consent_get", { modelId });
}

export async function licenseConsentSave(modelId: string, license: string): Promise<void> {
  if (isTauri()) await invoke("license_consent_save", { modelId, license });
}

export async function licenseConsentList(): Promise<LicenseConsent[]> {
  if (!isTauri()) return [];
  return invoke<LicenseConsent[]>("license_consent_list");
}
