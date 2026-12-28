import { Download, FolderOpen, LoaderCircle, RefreshCw, Wrench } from "lucide-react";
import { openBundlesDir } from "../../lib/tauri";
import { chipsetLabel } from "../../lib/storeLogic";
import { useEngineUpdateStore } from "../../stores/useEngineUpdateStore";
import { useModelStore } from "../../stores/useModelStore";
import type { CatalogEntry } from "../../types/studio";
import { btn, btnPrimary, chip } from "./ui";

const FALLBACK_CHIPSETS = [
  "qualcomm-snapdragon-x2-elite",
  "qualcomm-snapdragon-x-elite",
  "qualcomm-snapdragon-x-plus-8-core",
];

/** Qualcomm AI Hub bridge: isolated Python venv with `qai_hub_models_cli` (live catalog, NPU metrics, bundle download). */
export function AiHubPanel({ curated }: { curated: CatalogEntry[] }) {
  const { bridge, hubCatalog, hubLoading, chipset, transfer } = useModelStore();
  const { setupBridge, loadHubCatalog, setChipset, installBundle } = useModelStore.getState();
  const part = useEngineUpdateStore((s) => s.aihub);
  const checkVersions = useEngineUpdateStore((s) => s.check);
  const installing = transfer?.key === "bridge:setup";
  const ready = bridge?.cliReady === true;

  const chipsets = hubCatalog
    ? [...new Set(hubCatalog.models.flatMap((m) => m.chipsets))].filter((c) => c.includes("snapdragon-x")).sort()
    : FALLBACK_CHIPSETS;
  const options = chipsets.includes(chipset) ? chipsets : [chipset, ...chipsets];

  const curatedIds = new Set(curated.map((e) => e.aihubId));
  const extra = (hubCatalog?.models ?? []).filter((m) => !curatedIds.has(m.id) && m.chipsets.includes(chipset));

  return (
    <section className="border border-[#232734] rounded-[6px] bg-[#12141A]">
      <header className="px-3 py-2 border-b border-[#232734] flex items-center gap-2 text-[12px]">
        <span className="font-semibold">Qualcomm AI Hub</span>
        <span className="text-[#8B92A5]">live catalog, NPU metrics, offline bundles</span>
        <span className={`ml-auto font-mono-tabular text-[11px] ${ready ? "text-[#34D399]" : "text-[#FBBF24]"}`}>
          {ready ? "bridge ready" : "bridge not installed"}
        </span>
      </header>

      <div className="p-3 space-y-2.5 text-[12px]">
        {!ready && (
          <div className="space-y-2">
            <p className="text-[#8B92A5] leading-[1.5]">
              The bridge installs the official <span className="font-mono-tabular">qai_hub_models_cli</span> package from PyPI into its own
              virtual environment ({bridge?.pyenvDir || "pyenv"}). Your global Python is not modified.
            </p>
            <p className="font-mono-tabular text-[11px]">
              Python 3.10-3.13:{" "}
              {bridge?.pythonFound ? (
                <span className="text-[#34D399]">{bridge.pythonVersion}</span>
              ) : (
                <span className="text-[#FBBF24]">not found. Install it from python.org and enable "Add to PATH".</span>
              )}
            </p>
            <button className={btnPrimary} disabled={!bridge?.pythonFound || transfer !== null} onClick={() => void setupBridge()}>
              {installing ? <LoaderCircle size={12} className="animate-spin" /> : <Wrench size={12} />}
              {installing ? "Installing" : "Install AI Hub bridge"}
            </button>
          </div>
        )}

        {ready && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-[#8B92A5]">
                Chipset
                <select
                  value={chipset}
                  onChange={(e) => setChipset(e.target.value)}
                  className="bg-[#0C0D10] border border-[#232734] rounded-[4px] px-1.5 py-[3px] text-[11.5px] text-[#E5E7EB] outline-none focus:border-[#38BDF8]"
                >
                  {options.map((c) => (
                    <option key={c} value={c}>
                      {chipsetLabel(c)}
                    </option>
                  ))}
                </select>
              </label>
              <button className={btn} disabled={hubLoading} onClick={() => void loadHubCatalog()}>
                {hubLoading ? <LoaderCircle size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                {hubCatalog ? "Refresh live catalog" : "Load live catalog"}
              </button>
              <button className={btn} onClick={() => void openBundlesDir()}>
                <FolderOpen size={12} /> Bundles folder
              </button>
              {(part?.newer || installing) && (
                <button
                  className={btn}
                  disabled={transfer !== null}
                  title={`qai_hub_models_cli ${part?.current} -> ${part?.latest} from PyPI`}
                  onClick={() => void setupBridge().then(() => checkVersions(true))}
                >
                  {installing ? <LoaderCircle size={12} className="animate-spin" /> : <Download size={12} />}
                  {installing ? "Updating" : `Update bridge to ${part?.latest}`}
                </button>
              )}
              {hubCatalog && (
                <span className="font-mono-tabular text-[11px] text-[#8B92A5] ml-auto">
                  {hubCatalog.models.length} models · {hubCatalog.source}
                  {hubCatalog.error ? " (offline)" : ""}
                </span>
              )}
            </div>
            {hubCatalog?.error && <p className="text-[11px] text-[#FBBF24] break-words">{hubCatalog.error}</p>}

            {extra.length > 0 && (
              <div>
                <p className="text-[11px] text-[#8B92A5] mb-1.5">More NPU models for {chipsetLabel(chipset)} from the live catalog</p>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-1.5">
                  {extra.map((m) => (
                    <div key={m.id} className="border border-[#232734] rounded-[4px] bg-[#0C0D10] px-2 py-1.5 flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] text-[#E5E7EB] truncate">{m.displayName}</div>
                        <div className="flex gap-1 mt-0.5">
                          <span className={chip}>{m.vlm ? "VLM" : "LLM"}</span>
                          {m.quantized && <span className={chip}>quantized</span>}
                        </div>
                      </div>
                      <button
                        className={btn}
                        disabled={transfer !== null}
                        title="Download the NPU bundle with the AI Hub CLI"
                        onClick={() =>
                          void installBundle(
                            {
                              id: `aihub:${m.id}`,
                              name: m.displayName,
                              publisher: "Qualcomm AI Hub",
                              source: "aihub",
                              kind: m.vlm ? "vlm" : "llm",
                              aihubId: m.id,
                              paramsB: 0,
                              capabilities: [],
                              note: "",
                            },
                            null,
                          )
                        }
                      >
                        <Download size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
