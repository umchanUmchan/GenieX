export type TargetMode = "wos" | "remote" | "x64";

/** "beginner" is the short Korean screen; "expert" is the full workbench. */
export type UiMode = "beginner" | "expert";
/** Language of the beginner screen; the workbench is English only. */
export type Language = "ko" | "en";
/** "system" follows the Windows app color. */
export type Theme = "dark" | "light" | "system";

/** "settings" is a page of the beginner screen only. */
export type WorkbenchTab = "chat" | "library" | "arena" | "models" | "cloud" | "settings";

export type PowerMode = "burst" | "balanced" | "efficiency";

/** Where models run. Everything but "auto" means only there, with no fallback. */
export type ComputeDevice = "auto" | "cpu" | "dgpu" | "igpu" | "npu";

/** "live" talks to the real runtimes (llama-server / geniex); "mock" is the M0 simulator. */
export type BackendMode = "live" | "mock";

export interface DxCoreAdapterInfo {
  name: string;
  kind: string;
  isHardware: boolean;
  supportsCompute: boolean;
  supportsGraphics: boolean;
  /** A separate graphics card; the engine offloads to it. Decided by the backend. */
  isDiscreteGpu: boolean;
  /** A GPU built into the processor that the user may pick. Decided by the backend. */
  isIntegratedGpu: boolean;
  dedicatedMb?: number | null;
  /** `0xHIGH_0xLOW`, as in Windows `GPU Engine` counter instance names. */
  luid?: string | null;
  driverVersion?: string | null;
}

export interface HardwareInfo {
  osName: string;
  osVersion: string;
  arch: string;
  isWosArm64: boolean;
  /** "25H2"; `osVersion` has the build number. */
  osRelease: string | null;
  /** Maker and model of the PC. */
  pcModel: string | null;
  biosVersion: string | null;
  cpuBrand: string;
  physicalCores: number | null;
  logicalCores: number;
  cpuMhz: number | null;
  /** Instruction sets that matter for speed on the CPU, such as "AVX2". */
  cpuFeatures: string[];
  totalRamGb: number;
  usedRamGb: number;
  adapters: DxCoreAdapterInfo[];
  geniexDetected: boolean;
  geniexPath: string | null;
  x64RuntimeDir: string;
  x64RuntimeReady: boolean;
}

export interface ModelCatalogEntry {
  id: string;
  displayName: string;
  category: "aihub" | "gguf" | "local" | string;
  lane: string;
  capabilities: string[];
  estRamGb: number;
  installed: boolean;
}

export interface StreamChunk {
  token: string;
  reasoning: string;
  done: boolean;
  ttftMs: number | null;
  decodeTps: number | null;
  promptTps: number | null;
  engineBadge: string;
  totalTokens: number;
  /** Last chunk only: the whole prompt, and the part of it the engine did not read again. */
  promptTokens: number | null;
  cachedTokens: number | null;
  /** Last chunk only: the engine's build, such as "b2566-252282aa". */
  engineBuild: string | null;
  /** Set on the last chunk when the reply ran out of room before it was finished. */
  truncated: boolean;
  error: string | null;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  attachmentLabel?: string;
  /** Pictures of a user turn (Data URLs). Kept in memory only: a reopened chat has none. */
  images?: string[];
  /** Recordings the model heard itself, as sent. In memory only, like the pictures. */
  audios?: string[];
  engineBadge?: string;
  ttftMs?: number;
  decodeTps?: number;
  totalTokens?: number;
  error?: string;
  /** The reply was stopped because the model kept repeating itself. */
  looped?: boolean;
  /** The reply ran out of room before it was finished. */
  truncated?: boolean;
  /** The document had no answer, and the picture is being asked about. */
  looking?: boolean;
  /** What a reply about an attached document rests on. */
  sources?: AnswerSources;
}

// ---- document attachments ---------------------------------------------------------

export type DocBlock =
  | { kind: "heading"; text: string; page: number | null }
  | { kind: "text"; text: string; page: number | null }
  | { kind: "table"; rows: string[][]; page: number | null };

export interface DocContent {
  pages: number | null;
  blocks: DocBlock[];
  chars: number;
  /** Characters left out because the document does not show them. */
  hiddenChars: number;
  /** Part of the document is missing: too long, or a part could not be read. */
  incomplete: boolean;
  /** Pages of a PDF whose text could not be read, or only a part of it. */
  unreadPages: number[];
}

export type DocErrorCode =
  | "scanned"
  | "needsPassword"
  | "wrongPassword"
  | "encrypted"
  | "lockedHwp"
  | "oldHwp"
  | "empty"
  | "tooBig"
  | "unsupported"
  | "broken"
  | "missing"
  | "tooSlow";

/** A piece of a document short enough to show a model next to others. */
export interface Passage {
  head: string;
  text: string;
  rows?: string[][];
  page: number | null;
  /** The file it is from, when all of "내 문서" was searched. */
  file?: LibraryFile;
}

export interface AttachedDocument {
  name: string;
  /** Only known when it was picked with the button, not dropped into the window. */
  path?: string;
  title: string;
  pages: number | null;
  chars: number;
  hiddenChars: number;
  incomplete: boolean;
  unreadPages: number[];
  passages: Passage[];
}

export interface AnswerSources {
  name: string;
  path?: string;
  /** What to show beside the reply; `n` is the number the model was given for it. */
  passages: (Passage & { n: number })[];
  /**
   * cited: the reply names them. similar: it names none, these are the closest. missing: not in the
   * document. none: the reply does not come from the document, so there is nothing to show.
   */
  basis: "cited" | "similar" | "missing" | "none";
  /** The reply only names the files of an earlier answer. This is that answer, which the passages are for. */
  claim?: string;
  /** The document had no answer, so the model was asked again about the picture: this is that reply. */
  fromPicture?: boolean;
  /** The model was shown all of the document to find the answer, so asking again shows it nothing new. */
  readAll?: boolean;
  /** Share of the document the model was shown, in percent, when that matters for the reply. */
  readPercent?: number;
  /** A sentence meant for an AI, not for the reader. It was not shown to the model. */
  leftOut?: string;
  /** Figures in the reply that the document does not have as they are written. */
  unfound?: string[];
  /** Nothing was found, and the question was not in the language of the document. */
  otherLanguage?: boolean;
  /** Set for a reply from "내 문서". Every passage names its file then. */
  library?: {
    /** Passages of other files that say something close to those the reply rests on. */
    others: Passage[];
    /** The file `leftOut` is from. */
    leftOutFrom?: string;
    /** A summary of what was found, and not of a whole document. */
    summary?: boolean;
  };
}

// ---- "내 문서": all documents in the folders the user picked ---------------------------

export interface LibraryFile {
  id: number;
  name: string;
  path: string;
  /** The folders that lead to it: "업무 자료 › 인사". */
  place: string;
  /** Milliseconds since 1970. */
  modified: number;
}

export interface LibraryHit extends Passage {
  /** Its place among the passages of the document. */
  seq: number;
  title: string;
  file: LibraryFile;
  /** How close its meaning is to the question, up to 1. Null without the search model. */
  closeness: number | null;
}

export interface LibraryFound {
  hits: LibraryHit[];
  /** Searched by meaning too, and not only by words. */
  byMeaning: boolean;
}

export interface LibraryFolder {
  id: number;
  path: string;
  name: string;
  paused: boolean;
  /** Not there now: unplugged, moved or deleted. */
  missing: boolean;
  total: number;
  /** Files that need no more reading, those that cannot be read included. */
  read: number;
  failed: number;
  /** Files that can be found by their meaning. */
  understood: number;
}

export type LibraryErrorCode = DocErrorCode | "partial" | "cloudOnly" | "unreadable";

export interface LibraryStatus {
  folders: LibraryFolder[];
  problemCount: number;
  problems: { name: string; path: string; error: LibraryErrorCode }[];
  bytes: number;
  meaning: "noEngine" | "noModel" | "working" | "battery" | "failed" | "paused" | "ready";
  /** The program that runs the search model is still to be downloaded with it. */
  engineToo: boolean;
  secondsLeft: number | null;
  tooMany: boolean;
  maxFiles: number;
  reading: boolean;
}

export type FolderProblem = "tooBroad" | "known" | "missing";

/** A stretch of text with one formatting, as the Word writer takes it. */
export interface WordRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
}

export type WordBlock =
  | { kind: "heading"; level: number; runs: WordRun[] }
  | { kind: "text" | "quote" | "code"; runs: WordRun[] }
  /** `list` tells one list from the next; `number` is null for bullets. */
  | { kind: "item"; level: number; list: number; number: number | null; runs: WordRun[] }
  | { kind: "table"; rows: WordRun[][][] };

export interface LogLine {
  id: string;
  ts: string;
  source: string;
  message: string;
}

export interface GgufModel {
  id: string;
  fileName: string;
  path: string;
  sizeGb: number;
  vision: boolean;
}

export interface RemoteInfo {
  connected: boolean;
  baseUrl: string | null;
  authenticated: boolean;
}

export interface RuntimeStatus {
  x64: { ready: boolean; runtimeDir: string; modelsDir: string; ggufs: GgufModel[] };
  geniex: { detected: boolean; path: string | null; serving: boolean };
  remote: RemoteInfo;
  remoteHost: { active: boolean; port: number | null; pin: string | null; addresses: string[] };
}

export interface InstallProgress {
  stage: "resolve" | "download" | "verify" | "extract" | "done" | string;
  downloaded: number;
  total: number | null;
  message: string;
}

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
}

/** A program the app uses but does not contain. */
export interface PartVersion {
  current: string;
  latest: string | null;
  newer: boolean;
  error: string | null;
}

/** null when the part is not installed. */
export interface EngineVersions {
  geniex: PartVersion | null;
  aihub: PartVersion | null;
}

export interface SessionRow {
  id: string;
  title: string;
  modelId: string;
  target: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastTtftMs: number | null;
}

export interface MessageRow {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string | null;
  attachmentLabel?: string | null;
  engineBadge?: string | null;
  ttftMs?: number | null;
  decodeTps?: number | null;
  totalTokens?: number | null;
  /** `AnswerSources` as JSON. */
  sources?: string | null;
}

export interface HistoryMessage {
  role: string;
  content: string;
  /** Data URLs of the pictures this message was sent with. */
  images?: string[];
}

export interface ChatRequestPayload {
  model: string;
  prompt: string;
  history: HistoryMessage[];
  images: string[];
  /** Base64 audio Data URLs (16 kHz mono WAV) for models with a native audio encoder. */
  audios?: string[];
  temperature: number;
  nCtx: number;
  powerMode: PowerMode;
  enableThink: boolean;
  device: ComputeDevice;
  /** Cap on generated tokens (the Arena sets it to keep runs comparable). */
  maxTokens?: number;
}

// ---- M2: AI Hub & Model Store -------------------------------------------------

export type StorePlatform = "wos" | "x64";

export interface CatalogEntry {
  id: string;
  name: string;
  publisher: string;
  source: "aihub" | "hf-gguf";
  kind: "llm" | "vlm";
  /** `geniex pull` name (AI Hub entries). */
  pullName?: string;
  /** Qualcomm AI Hub model id, e.g. `qwen3_4b`. */
  aihubId?: string;
  /** Hugging Face repo (GGUF entries). */
  repo?: string;
  quants?: string[];
  defaultQuant?: string;
  mmproj?: boolean;
  gated?: boolean;
  paramsB: number;
  capabilities: string[];
  note: string;
  installedQuants?: { quant: string; id: string }[];
}

export interface GeniexModelRow {
  name: string;
  size?: number;
  runtime?: string;
  type?: string;
  precisions?: string[];
}

/** A model folder picked for conversion to GGUF. `problem` is a code of `lib/ggufConvert`. */
export interface SourceModel {
  name: string;
  modelType: string | null;
  sizeBytes: number;
  q4Bytes: number;
  q8Bytes: number;
  vision: boolean;
  problem: string | null;
  about: string | null;
}

export interface GgufToolStatus {
  ready: boolean;
  onDisk: boolean;
}

export interface GgufConvertResult {
  id: string;
  label: string;
  /** The model can look at pictures, but that part could not be converted. */
  picturePartFailed: boolean;
}

export interface StoreSnapshot {
  catalog: { schema: number; entries: CatalogEntry[] };
  platform: StorePlatform;
  modelsDir: string;
  ggufs: GgufModel[];
  geniexFound: boolean;
  geniexModels: GeniexModelRow[] | null;
  geniexError: string | null;
}

export interface BridgeStatus {
  pythonFound: boolean;
  pythonVersion: string | null;
  venvReady: boolean;
  cliReady: boolean;
  pyenvDir: string;
}

export interface AiHubModel {
  id: string;
  displayName: string;
  llm: boolean;
  vlm: boolean;
  quantized: boolean;
  chipsets: string[];
}

export interface AiHubCatalog {
  models: AiHubModel[];
  source: "live" | "cache";
  error: string | null;
}

export interface PerfRow {
  device: string;
  precision: string;
  contextLength: number;
  decodeTps: number | null;
  prefillTps: number | null;
}

export interface AiHubInstallResult {
  bundlePath: string;
  importedAs: string | null;
}

export interface LoadInfo {
  badge: string;
  loadMs: number;
}

/** What the store can do with a catalog entry on this machine, for the selected target. */
export interface EntryView {
  installed: boolean;
  /** Id to hand to `load_model`; null when not installed or not runnable here. */
  modelId: string | null;
  /** Name to pass to `geniex remove`: the cached name, whatever the execution target. */
  installedName: string | null;
  /** How the model is obtained on this machine. */
  action: "download" | "pull" | "bundle-only" | "none";
  /** Why the model cannot be loaded or fetched here (shown to the user). */
  blocker: string | null;
  /** GGUF at Q4_0: the quantization Hexagon NPU runs best. */
  npuQuant: boolean;
  installedQuants: string[];
}

// ---- M3: multimodal pipeline ----------------------------------------------------

/** `null` means the capability could not be determined; the server then decides. */
export interface ModelCaps {
  vision: boolean | null;
  audio: boolean | null;
  reason: string;
}

export interface SttModel {
  name: string;
  file: string;
  path: string;
  sizeMb: number;
}

export interface SttStatus {
  runtimeFound: boolean;
  runtimeDir: string;
  modelsDir: string;
  models: SttModel[];
  ready: boolean;
}

export interface Screenshot {
  dataUrl: string;
  width: number;
  height: number;
}

// ---- M4: telemetry, arena, bench ------------------------------------------------

export interface EngineUtil {
  available: boolean;
  percent: number;
  instances: number;
  reason: string | null;
}

export interface Throughput {
  prefillTps: number | null;
  decodeTps: number | null;
  avgPrefillTps: number | null;
  avgDecodeTps: number | null;
}

export interface ServeModelState {
  id: string;
  state: string;
  device: string;
  runtime: string;
  idleSeconds: number;
}

export interface ServeStatus {
  alive: boolean;
  version: string | null;
  uptimeSeconds: number;
  models: ServeModelState[];
}

/** One GPU or NPU as Windows measured it. `null` means that Windows does not report the value. */
export interface AdapterUsage {
  name: string;
  kind: string;
  util: EngineUtil;
  dedicatedMb: number | null;
  dedicatedTotalMb: number | null;
  sharedMb: number | null;
  engineMb: number | null;
}

/** Memory llama.cpp set aside on one device, in MiB. */
export interface DeviceMemory {
  name: string;
  kind: "cpu" | "gpu" | "npu";
  modelMb: number;
  contextMb: number;
  computeMb: number;
}

export interface EngineMemory {
  devices: DeviceMemory[];
  /** Layers on a GPU or NPU, and all layers of the model. */
  layersOffloaded: [number, number] | null;
}

/** Running totals of the PC; two readings give what was used in between. Null: not measured here. */
export interface UsageTotals {
  /** Energy of the whole PC, and the clock of the meter that counts it. */
  energyJ: number | null;
  meterMs: number | null;
  cpuIdleMs: number | null;
  cpuAllMs: number | null;
  onBattery: boolean;
}

export interface TelemetrySample {
  tsMs: number;
  appRssMb: number;
  ramUsedGb: number;
  ramTotalGb: number;
  /** Whole-PC CPU use; null for the first sample. */
  cpuPercent: number | null;
  /** `cpuPercent` is the engine's share of the whole PC's CPU; null for its first sample. */
  engine: { pid: number; name: string; rssMb: number; cpuPercent: number | null } | null;
  gpu: EngineUtil;
  npu: EngineUtil;
  adapters: AdapterUsage[];
  /** From the engine's log; when it is null the note says why, if a model is loaded. */
  engineMemory: EngineMemory | null;
  engineMemoryNote: string | null;
  /** The x64 engine runs part of the model on the CPU because it did not fit on the card. */
  gpuSplit: boolean;
  throughput: Throughput | null;
  requestsProcessing: number | null;
  kvCacheRatio: number | null;
  status: ServeStatus | null;
  notes: string[];
}

export interface Stat {
  median: number;
  min: number;
  max: number;
  mean: number;
  stdev: number;
}

export interface BenchCell {
  cellId: string;
  tool: string;
  plugin: string;
  device: string;
  model: string;
  ttftMs: Stat | null;
  prefillTps: Stat | null;
  decodeTps: Stat | null;
  nPrompt: number | null;
  nGen: number | null;
  repetitions: number | null;
  schemaVersion: string | null;
}

export interface MatrixRow {
  cellId: string;
  plugin: string;
  device: string;
  model: string;
}

export interface ToolStatus {
  found: boolean;
  path: string | null;
  supported: boolean;
  note: string;
}

export interface BenchStatus {
  llamaBench: ToolStatus;
  geniexBench: ToolStatus;
}

export interface RunRow {
  id: string;
  kind: "arena" | "bench";
  title: string;
  config: unknown;
  result: unknown;
  createdAt: number;
}

export interface AdvancedOptions {
  qairtLib: string | null;
  hexMmSelect: number | null;
  hexMmFwht: number | null;
  hexFaSelect: number | null;
  hexagonDevices: number | null;
  detailedLog: boolean;
}

export interface AdvancedView {
  options: AdvancedOptions;
  preview: string;
  restarted: boolean;
}

// ---- M5: AI Hub cloud bridge ----------------------------------------------------

export interface TokenStatus {
  saved: boolean;
  hint: string | null;
  storage: string;
}

export interface CloudStatus {
  venvReady: boolean;
  clientReady: boolean;
  tokenSaved: boolean;
  tokenHint: string | null;
}

export interface CloudJob {
  id: string;
  kind: "compile" | "link" | string;
  name: string;
  device: string;
  state: string;
  success: boolean;
  date: string;
  url: string;
}

/** A device AI Hub can build a context binary for. */
export interface CloudDevice {
  name: string;
  os: string;
  chipset: string;
  /** Hexagon NPU generation, such as v73. */
  hexagon: string;
  windows: boolean;
  /** Without it the NPU runs quantized models only. */
  fp16: boolean;
}

export interface ModelInspection {
  kind: "onnx" | "exported" | "torchscript" | "dlc";
  /** Exactly what an upload would send. */
  files: { name: string; bytes: number }[];
  bytes: number;
  /** Known for ONNX only; null is a dynamic dimension. */
  inputs: { name: string; shape: (number | null)[]; dtype: string }[];
}

export interface ConvertRequest {
  path: string;
  device: string;
  deviceOs: string;
  name: string;
  output: "context_binary" | "dlc";
  inputs: { name: string; shape: number[]; dtype: string }[];
  qairtVersion: string;
  compileOptions: string;
  linkOptions: string;
}

export interface SubmittedJobs {
  compileJob: CloudJob | null;
  linkJob: CloudJob | null;
  /** The compile job was accepted but the link job after it was not. */
  linkError: string | null;
}

export interface CloudJobDetail extends CloudJob {
  message: string;
  options: string;
}

export interface Downloaded {
  path: string;
  bytes: number;
  isZip: boolean;
}

export interface LicenseConsent {
  modelId: string;
  license: string;
  acceptedAt: number;
}
