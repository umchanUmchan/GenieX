/**
 * User preferences kept between launches (localStorage of the app's webview).
 * Only the fields listed here are ever written: never tokens, PINs, prompts or addresses.
 */
import type { ComputeDevice, Language, PowerMode, Theme, UiMode } from "../types/studio";

export interface SavedSettings {
  uiMode: UiMode;
  language: Language;
  theme: Theme;
  powerMode: PowerMode;
  /** Where models run; a choice this PC cannot use counts as "auto" (see lib/device). */
  device: ComputeDevice;
  temperature: number;
  contextLength: number;
  enableThink: boolean;
  ttsEnabled: boolean;
  drawerCollapsed: boolean;
  /** Look for a newer app version at start. */
  autoUpdateCheck: boolean;
  /** Show, greyed out, what this PC cannot use (Snapdragon-only parts on another PC). */
  showUnsupported: boolean;
  /** The chat model in use; replaced at start when it is no longer on this PC. */
  activeModelId: string;
  activeModelLane: string;
}

/** Korean on a Korean Windows, English everywhere else. */
export function systemLanguage(locale = typeof navigator === "undefined" ? "" : navigator.language): Language {
  return /^ko\b/i.test(locale ?? "") ? "ko" : "en";
}

export const DEFAULT_SETTINGS: SavedSettings = {
  uiMode: "beginner",
  language: systemLanguage(),
  theme: "dark",
  powerMode: "balanced",
  device: "auto",
  temperature: 0.6,
  contextLength: 4096,
  // On a CPU, thinking first can take minutes. Snapdragon starts with it on: see `thinkIsSaved`.
  enableThink: false,
  ttsEnabled: false,
  drawerCollapsed: true,
  autoUpdateCheck: true,
  showUnsupported: false,
  activeModelId: "ai-hub-models/Qwen2.5-VL-7B-Instruct",
  activeModelLane: "QAIRT NPU",
};

const KEY = "geniex-studio.settings.v1";

type Store = Pick<Storage, "getItem" | "setItem">;

function webStorage(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const bool = (v: unknown) => typeof v === "boolean";
const text = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 300;
const between = (lo: number, hi: number) => (v: unknown) => typeof v === "number" && v >= lo && v <= hi;

const VALID: { [K in keyof SavedSettings]: (v: unknown) => boolean } = {
  uiMode: (v) => v === "beginner" || v === "expert",
  language: (v) => v === "ko" || v === "en",
  theme: (v) => v === "dark" || v === "light" || v === "system",
  powerMode: (v) => v === "burst" || v === "balanced" || v === "efficiency",
  device: (v) => v === "auto" || v === "cpu" || v === "dgpu" || v === "igpu" || v === "npu",
  temperature: between(0, 1),
  contextLength: (v) => between(1024, 8192)(v) && (v as number) % 1024 === 0,
  enableThink: bool,
  ttsEnabled: bool,
  drawerCollapsed: bool,
  autoUpdateCheck: bool,
  showUnsupported: bool,
  activeModelId: text,
  activeModelLane: text,
};

const FIELDS = Object.keys(DEFAULT_SETTINGS) as (keyof SavedSettings)[];

function readSaved(store: Store | null): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(KEY) ?? "{}");
    if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
  } catch {
    // Unreadable: start from the defaults.
  }
  return {};
}

const THINK_RESET = "geniex-studio.think-reset.v1";

/**
 * Up to 0.4.2 thinking was on unless turned off, and every setting was saved together, so people who
 * never chose it have it saved as on; on a plain PC it makes a reply several times slower. True
 * once, on the first start that asks: then it is turned off where a new install has it off, and
 * whoever turns it on after that keeps it.
 */
export function takeThinkReset(store: Store | null = webStorage()): boolean {
  try {
    if (!store || store.getItem(THINK_RESET)) return false;
    store.setItem(THINK_RESET, "done");
    return true;
  } catch {
    return false;
  }
}

/** False on a fresh install: `enableThink` then starts as suits the PC, once that is known. */
export function thinkIsSaved(store: Store | null = webStorage()): boolean {
  return VALID.enableThink(readSaved(store).enableThink);
}

/** Saved preferences; a missing or damaged value falls back to its default, field by field. */
export function loadSettings(store: Store | null = webStorage()): SavedSettings {
  const saved = readSaved(store);
  return Object.fromEntries(
    FIELDS.map((k) => [k, VALID[k](saved[k]) ? saved[k] : DEFAULT_SETTINGS[k]]),
  ) as unknown as SavedSettings;
}

export function saveSettings(state: SavedSettings, store: Store | null = webStorage()): void {
  try {
    store?.setItem(KEY, JSON.stringify(Object.fromEntries(FIELDS.map((k) => [k, state[k]]))));
  } catch {
    // Storage is full or blocked: the settings still apply to this run.
  }
}

export function settingsChanged(a: SavedSettings, b: SavedSettings): boolean {
  return FIELDS.some((k) => a[k] !== b[k]);
}
