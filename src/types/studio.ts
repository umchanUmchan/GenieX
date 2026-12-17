export type TargetMode = "wos" | "remote" | "x64";

export type WorkbenchTab = "chat" | "arena" | "models" | "cloud";

export type PowerMode = "burst" | "balanced" | "efficiency";

/** "live" talks to the real runtimes (llama-server / geniex); "mock" is the M0 simulator. */
export type BackendMode = "live" | "mock";

export interface DxCoreAdapterInfo {
  name: string;
  kind: string;
  isHardware: boolean;
  supportsCompute: boolean;
  supportsGraphics: boolean;
}

export interface HardwareInfo {
  osName: string;
  osVersion: string;
  arch: string;
  isWosArm64: boolean;
  cpuBrand: string;
  logicalCores: number;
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
  error: string | null;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  attachmentLabel?: string;
  engineBadge?: string;
  ttftMs?: number;
  decodeTps?: number;
  totalTokens?: number;
  error?: string;
}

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
}

export interface ChatRequestPayload {
  model: string;
  prompt: string;
  history: { role: string; content: string }[];
  images: string[];
  /** Base64 audio Data URLs (16 kHz mono WAV) for models with a native audio encoder. */
  audios?: string[];
  temperature: number;
  nCtx: number;
  powerMode: PowerMode;
  enableThink: boolean;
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
