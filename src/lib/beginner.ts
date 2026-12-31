/** Rules of the beginner screen (no UI here, so they can be tested). */
import type { Notice } from "../stores/useModelStore";
import type { CatalogEntry, ModelCatalogEntry, RuntimeStatus, StoreSnapshot, TargetMode } from "../types/studio";
import type { BeginnerText } from "./beginnerText";
import { canonicalModelName, entryView, fitsMemory, isOneForAll, modelBillions } from "./storeLogic";

/** What still has to be done before the first chat. */
export type SetupStage = "checking" | "engine" | "model" | "ready";

export function setupStage(s: {
  runtime: RuntimeStatus | null;
  target: TargetMode;
  catalogLoaded: boolean;
  offered: ModelCatalogEntry[];
}): SetupStage {
  if (!s.runtime || !s.catalogLoaded) return "checking";
  if (s.target === "wos" && !s.runtime.geniex.detected) return "engine";
  if (s.target === "x64" && !s.runtime.x64.ready) return "engine";
  return s.offered.length > 0 ? "ready" : "model";
}

export interface Pick {
  entry: CatalogEntry;
  kind: keyof BeginnerText["picks"];
}

interface PickRule {
  id: string;
  kind: Pick["kind"];
  /** Only for a PC with this much memory; without it, for every PC. */
  memory?: "roomy" | "small";
  /** The same model in another form. Who has that one is not offered this one. */
  sameAs?: string;
}

/**
 * Qwen3.5 4B takes 3.8 to 4.6 GB while it runs on a CPU, about 1.5 GB more than Qwen3 4B. That is
 * more than Windows leaves free on an 8 GB PC, and fits on the next size sold, 12 GB. There it is
 * the one model a beginner needs: next to Qwen3 4B it got 59 of 62 document questions right against
 * 55 and writes about 10% slower but shorter, and next to Qwen3 VL 2B it got 29 of 33 Korean
 * picture questions right against 12.
 */
const ROOMY_RAM_GB = 10;

/** Shown in this order; the first one that is left is marked as recommended. */
const PICKS: Record<"wos" | "x64", PickRule[]> = {
  wos: [
    // On the Snapdragon NPU it got 65 of 77 questions about documents right, the same model from AI Hub
    // 54. It writes as fast, takes 3.4 GB instead of 5.0, and none of its replies had broken characters.
    { id: "gguf:unsloth/Qwen3-4B-Instruct-2507-GGUF", kind: "daily", sameAs: "aihub:qwen3_4b_instruct_2507" },
    { id: "aihub:qwen3_vl_4b_instruct", kind: "photos" },
    { id: "aihub:qwen3_1_7b", kind: "light" },
    { id: "aihub:qwen3_8b", kind: "strong" },
  ],
  x64: [
    { id: "gguf:unsloth/Qwen3.5-4B-GGUF", kind: "all", memory: "roomy" },
    { id: "gguf:unsloth/Qwen3-4B-GGUF", kind: "daily", memory: "small" },
    { id: "gguf:unsloth/Qwen3-VL-2B-Instruct-GGUF", kind: "photosLight", memory: "small" },
    { id: "gguf:unsloth/Qwen3-0.6B-GGUF", kind: "tiny" },
    { id: "gguf:unsloth/Qwen3-8B-GGUF", kind: "strong" },
  ],
};

/**
 * The few models worth offering first: obtainable on this PC and not installed yet.
 *
 * @param ramGb the RAM of this PC, or `null` while it is not known
 */
export function modelPicks(snap: StoreSnapshot, target: TargetMode, ramGb: number | null): Pick[] {
  if (target === "remote") return [];
  // Without GenieX a GGUF could be downloaded there, but not run.
  if (target === "wos" && !snap.geniexFound) return [];
  // The strong model is the next step for someone who knows how a 4B model does on this PC.
  const names = [...snap.ggufs.map((g) => g.id), ...(snap.geniexModels ?? []).map((m) => m.name)];
  const hasUsual = names.some((name) => (modelBillions(name) ?? 0) >= 3);
  const memory = ramGb !== null && ramGb < ROOMY_RAM_GB ? "small" : "roomy";
  const installed = (entry?: CatalogEntry) => Boolean(entry && entryView(entry, snap, target).installed);
  const hasAll = names.some(isOneForAll) || snap.catalog.entries.some((e) => isOneForAll(e.id) && installed(e));
  return PICKS[target].flatMap(({ id, kind, memory: only, sameAs }): Pick[] => {
    // Who already has the model for everything is not offered the smaller ones it replaces.
    if (only && (only !== memory || hasAll)) return [];
    const entry = snap.catalog.entries.find((e) => e.id === id);
    if (!entry || installed(entry) || installed(snap.catalog.entries.find((e) => e.id === sameAs))) return [];
    if (kind === "strong" && !(hasUsual && ramGb !== null && fitsMemory(entry.paramsB * 0.6, ramGb))) return [];
    const { action } = entryView(entry, snap, target);
    return action === "pull" || action === "download" ? [{ entry, kind }] : [];
  });
}

export function modelTitle(models: ModelCatalogEntry[], id: string): string {
  const key = (x: string) => canonicalModelName(x.split(":")[0]).toLowerCase();
  const hit = models.find((m) => key(m.id) === key(id));
  return hit?.displayName ?? id.slice(id.lastIndexOf("/") + 1);
}

/** Stored attachment labels are technical ("IMAGE x2 + AUDIO 3.1 s (native)"). */
export function attachmentLabelText(label: string, t: BeginnerText): string {
  if (label.startsWith("DOC ")) return label.slice(4);
  if (label.startsWith("DOCS ")) return t.labelLibrary(Number(label.slice(5)));
  return label
    .replace(/(?:BASE64_)?IMAGE x(\d+)/, (_, n: string) => t.labelImages(n))
    .replace(/AUDIO ([\d.]+) s(?: \([^)]*\))?/, (_, s: string) => t.labelAudio(s));
}

export function noticeText(n: Notice, t: BeginnerText): string {
  return n.code ? t.notices[n.code] : n.ok ? n.text : t.taskFailed(n.text);
}

export function stageText(stage: string, pct: number | null, t: BeginnerText): string {
  const name = (t.stages as Record<string, string>)[stage] ?? t.stages.other;
  return `${name}${pct === null ? "" : ` ${pct}%`}`;
}

/** A failed answer on the beginner screen. Known causes are said plainly, the rest keep the reason. */
export function chatErrorText(error: string, t: BeginnerText): string {
  if (error.startsWith("RUNTIME_MISSING")) return t.engineMissing;
  if (error.startsWith("OUT_OF_MEMORY")) return t.outOfMemory;
  if (error.startsWith("DEVICE_OUT_OF_MEMORY")) return t.deviceMemory;
  if (error.startsWith("DEVICE_")) return t.deviceFailed;
  if (error.startsWith("CONTEXT_FULL")) return t.contextFull;
  if (error.startsWith("NO_ANSWER")) return t.onlyThought;
  return t.answerFailed + error.replace(/^[A-Z_]+: /, "");
}

/** What to do about a failed update. The technical reason stays in the message. */
export function updateErrorText(error: string, t: BeginnerText): string {
  if (/still running|already running/.test(error)) return t.updateBusy;
  if (/not signed/.test(error)) return t.updateUnsigned;
  if (/No published version/.test(error)) return t.updateNone;
  if (/^The GenieX installer ended/.test(error)) return t.updateStopped;
  return t.updateFailed(error);
}
