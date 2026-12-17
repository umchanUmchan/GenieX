import type {
  CatalogEntry,
  EntryView,
  GeniexModelRow,
  InstallProgress,
  StoreSnapshot,
  TargetMode,
} from "../types/studio";

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The name GenieX caches a model under. Mirrors the SDK's `canonicalize_model_name`:
 * a bare name and the `ai-hub-models/` alias both land under `qualcomm/`, so
 * `geniex pull ai-hub-models/Qwen3-4B` is listed as `qualcomm/Qwen3-4B`.
 */
export function canonicalModelName(name: string): string {
  const i = name.indexOf("/");
  if (i < 0) return `qualcomm/${name}`;
  return name.slice(0, i).toLowerCase() === "ai-hub-models" ? `qualcomm/${name.slice(i + 1)}` : name;
}

/** The row `geniex list` reports for `name` (alias- and case-insensitive), if cached. */
export function findGeniexModel(
  models: GeniexModelRow[] | null,
  name: string,
): GeniexModelRow | undefined {
  const wanted = canonicalModelName(name).toLowerCase();
  return models?.find((m) => canonicalModelName(m.name).toLowerCase() === wanted);
}

/** Whether `geniex` has `repo` cached at `quant`. A row without precisions counts as present. */
export function geniexHasQuant(row: GeniexModelRow | undefined, quant: string): boolean {
  if (!row) return false;
  if (!row.precisions || row.precisions.length === 0) return true;
  return row.precisions.some((p) => eq(p, quant));
}

export function entryView(
  entry: CatalogEntry,
  snap: StoreSnapshot,
  target: TargetMode,
  quant?: string,
): EntryView {
  const geniexManaged = snap.platform === "wos" && snap.geniexFound;
  const base: EntryView = {
    installed: false,
    modelId: null,
    installedName: null,
    action: "none",
    blocker: null,
    npuQuant: false,
    installedQuants: [],
  };

  if (entry.source === "aihub") {
    if (!geniexManaged) {
      return {
        ...base,
        action: "bundle-only",
        blocker:
          snap.platform === "wos"
            ? "The geniex CLI was not found. Install GenieX to pull and run NPU models."
            : "NPU bundles run on Snapdragon (Windows on Snapdragon). On this PC you can download the bundle for offline use.",
      };
    }
    const row =
      findGeniexModel(snap.geniexModels, entry.pullName ?? "") ??
      findGeniexModel(snap.geniexModels, `local/${entry.aihubId ?? ""}`);
    const installed = row !== undefined;
    const blocker =
      installed && target === "x64"
        ? "Installed in GenieX. Switch the execution target to GenieX Local to run it."
        : null;
    return {
      ...base,
      installed,
      action: "pull",
      installedName: row?.name ?? null,
      modelId: installed && !blocker ? row!.name : null,
      blocker,
    };
  }

  // Hugging Face GGUF
  const q = quant ?? entry.defaultQuant ?? entry.quants?.[0] ?? "Q4_0";
  const repo = entry.repo ?? "";
  const npuQuant = q.toUpperCase() === "Q4_0";
  if (geniexManaged) {
    const row = findGeniexModel(snap.geniexModels, repo);
    const installed = geniexHasQuant(row, q);
    const installedQuants = (entry.quants ?? []).filter((x) => geniexHasQuant(row, x));
    return {
      ...base,
      installed,
      action: "pull",
      npuQuant,
      installedQuants,
      installedName: row ? `${row.name}:${q}` : null,
      modelId: installed && target !== "x64" ? `${repo}:${q}` : null,
      blocker:
        installed && target === "x64"
          ? "Installed in GenieX. Switch the execution target to GenieX Local to run it."
          : null,
    };
  }
  const found = entry.installedQuants?.find((x) => eq(x.quant, q));
  return {
    ...base,
    installed: found !== undefined,
    action: "download",
    npuQuant,
    installedQuants: (entry.installedQuants ?? []).map((x) => x.quant),
    modelId: found && target === "x64" ? found.id : null,
    blocker:
      found && target === "wos"
        ? "Downloaded for the x64 Compat Engine. Switch the execution target to x64 to run it."
        : null,
  };
}

/** 0-100 for a progress event, or null when the size is unknown. */
export function progressPercent(p: InstallProgress): number | null {
  if (p.total === null || p.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((p.downloaded / p.total) * 100)));
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function fmtParams(b: number): string {
  return b >= 1 ? `${Number.isInteger(b) ? b : b.toFixed(1)}B` : `${Math.round(b * 1000)}M`;
}

/** `qualcomm-snapdragon-x-elite` -> `Snapdragon X Elite`. */
export function chipsetLabel(id: string): string {
  const words = id
    .replace(/^qualcomm-/, "")
    .split("-")
    .map((w) => (/^(x\d?|\d+)$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)));
  return words.join(" ");
}

/** Best decode throughput per context length (rows from different precisions collapse). */
export function bestDecodeByContext(
  rows: { contextLength: number; decodeTps: number | null }[],
): { contextLength: number; decodeTps: number }[] {
  const best = new Map<number, number>();
  for (const r of rows) {
    if (r.decodeTps === null) continue;
    best.set(r.contextLength, Math.max(best.get(r.contextLength) ?? 0, r.decodeTps));
  }
  return [...best.entries()]
    .map(([contextLength, decodeTps]) => ({ contextLength, decodeTps }))
    .sort((a, b) => a.contextLength - b.contextLength);
}
