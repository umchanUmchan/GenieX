import { Box, Check, LoaderCircle, Play, Trash2 } from "lucide-react";
import { engineLabel } from "../../lib/engineLabel";
import { useModelStore } from "../../stores/useModelStore";
import { useStudioStore } from "../../stores/useStudioStore";
import type { StoreSnapshot } from "../../types/studio";
import { btn, btnLoaded, btnPrimary, chip } from "./ui";

/** Installed models that are not curated catalog entries: imported GGUFs, local bundles, manual copies. */
export function UnlistedModels({ snapshot }: { snapshot: StoreSnapshot }) {
  const loadedModelId = useStudioStore((s) => s.loadedModelId);
  const language = useStudioStore((s) => s.language);
  const { loadingKey, transfer } = useModelStore();
  const { loadId, removeRaw } = useModelStore.getState();

  const entries = snapshot.catalog.entries;
  const catalogGgufIds = new Set(entries.flatMap((e) => (e.installedQuants ?? []).map((q) => q.id)));
  const catalogNames = new Set(
    entries.flatMap((e) => [e.pullName, e.repo, e.aihubId ? `local/${e.aihubId}` : undefined]).filter(Boolean).map((n) => n!.toLowerCase()),
  );
  const ggufs = snapshot.ggufs.filter((g) => !catalogGgufIds.has(g.id));
  const geniex = (snapshot.geniexModels ?? []).filter((m) => !catalogNames.has(m.name.toLowerCase()));

  if (ggufs.length === 0 && geniex.length === 0) return null;

  const rows = [
    ...geniex.map((m) => ({
      kind: "geniex" as const,
      id: m.name,
      label: m.name,
      aihub: m.runtime?.toLowerCase() === "qairt",
      detail: [m.type, m.precisions?.join(", ")].filter(Boolean).join(" · "),
      loadId: m.name,
    })),
    ...ggufs.map((g) => ({
      kind: "gguf" as const,
      id: g.id,
      label: g.fileName.replace(/\.gguf$/i, ""),
      aihub: false,
      detail: `${g.sizeGb.toFixed(1)} GB`,
      loadId: g.id,
    })),
  ];

  return (
    <section className="border border-line rounded-[6px] bg-pane">
      <header className="px-3 py-2 border-b border-line text-[12px] font-semibold">Imported and local models</header>
      <ul className="divide-y divide-line">
        {rows.map((r) => {
          const loaded = loadedModelId === r.loadId;
          const loading = loadingKey === r.id;
          const engine = engineLabel(r.aihub, snapshot.platform === "wos", language);
          return (
            <li key={`${r.kind}:${r.id}`} className="px-3 py-2 flex items-center gap-2.5 text-[12px]">
              <Box size={14} className="text-muted shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-fg truncate font-mono-tabular">{r.label}</div>
                {r.detail && <div className="text-[11px] text-muted">{r.detail}</div>}
              </div>
              <span className={chip} title={engine.about}>{engine.name}</span>
              {loaded ? (
                <span className={btnLoaded}>
                  <Check size={12} /> Loaded
                </span>
              ) : (
                <button className={btnPrimary} disabled={loading || transfer !== null} onClick={() => void loadId(r.loadId, r.label, r.id)}>
                  {loading ? <LoaderCircle size={12} className="animate-spin" /> : <Play size={12} />}
                  {loading ? "Loading" : "Load"}
                </button>
              )}
              <button className={btn} disabled={loaded || transfer !== null} onClick={() => void removeRaw(r.kind, r.id, r.label)} title="Remove from disk">
                <Trash2 size={12} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
