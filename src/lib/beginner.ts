/** Rules of the beginner screen (no UI here, so they can be tested). */
import type { Notice } from "../stores/useModelStore";
import type { CatalogEntry, ModelCatalogEntry, RuntimeStatus, StoreSnapshot, TargetMode } from "../types/studio";
import type { BeginnerText } from "./beginnerText";
import { canonicalModelName, entryView, fitsMemory, modelBillions } from "./storeLogic";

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

/** Shown in this order; the first one that is left is marked as recommended. */
const PICKS: Record<"wos" | "x64", { id: string; kind: Pick["kind"] }[]> = {
  wos: [
    { id: "aihub:qwen3_4b_instruct_2507", kind: "daily" },
    { id: "aihub:qwen3_vl_4b_instruct", kind: "photos" },
    { id: "aihub:qwen3_1_7b", kind: "light" },
    { id: "aihub:qwen3_8b", kind: "strong" },
  ],
  x64: [
    { id: "gguf:unsloth/Qwen3-4B-GGUF", kind: "daily" },
    { id: "gguf:unsloth/Qwen3-VL-2B-Instruct-GGUF", kind: "photos" },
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
  // The strong model is the next step for someone who knows how a 4B model does on this PC.
  const names = [...snap.ggufs.map((g) => g.id), ...(snap.geniexModels ?? []).map((m) => m.name)];
  const hasUsual = names.some((name) => (modelBillions(name) ?? 0) >= 3);
  return PICKS[target].flatMap(({ id, kind }) => {
    const entry = snap.catalog.entries.find((e) => e.id === id);
    if (!entry) return [];
    if (kind === "strong" && !(hasUsual && ramGb !== null && fitsMemory(entry.paramsB * 0.6, ramGb))) return [];
    const view = entryView(entry, snap, target);
    const obtainable = view.action === "pull" || view.action === "download";
    return obtainable && !view.installed ? [{ entry, kind }] : [];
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
