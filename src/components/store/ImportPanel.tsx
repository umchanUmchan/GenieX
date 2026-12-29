import { FileUp, FolderOpen, PackageOpen } from "lucide-react";
import { useState, type ReactNode } from "react";
import { openModelsDir, pickPath } from "../../lib/tauri";
import { useModelStore } from "../../stores/useModelStore";
import { btn, btnPrimary, field } from "./ui";
import { SnapdragonOnly } from "../SnapdragonOnly";

function Block({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section className="border border-line rounded-[6px] bg-pane">
      <header className="px-3 py-2 border-b border-line flex items-center gap-2 text-[12px] font-semibold">
        {icon}
        {title}
      </header>
      <div className="p-3 space-y-2.5 text-[12px]">{children}</div>
    </section>
  );
}

/** Offline import: AI Hub bundle (folder or .zip) into GenieX, or a .gguf into the x64 models folder. */
export function ImportPanel() {
  const { snapshot, transfer } = useModelStore();
  const { importBundle, importGguf } = useModelStore.getState();
  const [bundlePath, setBundlePath] = useState("");
  const [bundleName, setBundleName] = useState("");
  const [bundleType, setBundleType] = useState<"auto" | "llm" | "vlm">("auto");
  const [ggufPath, setGgufPath] = useState("");
  const [pickError, setPickError] = useState<string | null>(null);

  const geniexReady = snapshot?.platform === "wos" && snapshot.geniexFound;
  const busy = transfer !== null;

  async function browse(mode: "file" | "folder", title: string, exts: string[], set: (p: string) => void) {
    setPickError(null);
    try {
      const p = await pickPath(mode, title, exts);
      if (p) set(p);
    } catch (err) {
      setPickError(String(err).replace(/^Error: /, ""));
    }
  }

  return (
    <div className="space-y-3 max-w-[760px]">
      <SnapdragonOnly>
      <Block title="Import Local Bundle (Qualcomm AI Engine Direct)" icon={<PackageOpen size={14} className="text-npu" />}>
        <p className="text-muted leading-[1.5]">
          Select an AI Hub bundle that is already on disk: the extracted folder (metadata.json plus .bin shards) or the
          downloaded .zip. It is registered with <span className="font-mono-tabular">geniex pull local/&lt;name&gt; --local-path</span>{" "}
          without any network access.
        </p>
        <div className="flex gap-1.5">
          <input
            className={`${field} flex-1`}
            value={bundlePath}
            onChange={(e) => setBundlePath(e.target.value)}
            placeholder="C:\models\qwen3_4b   or   C:\downloads\model.zip"
          />
          <button className={btn} onClick={() => void browse("folder", "Select bundle folder", [], setBundlePath)}>
            <FolderOpen size={12} /> Folder
          </button>
          <button className={btn} onClick={() => void browse("file", "Select AI Hub .zip", ["zip"], setBundlePath)}>
            <FileUp size={12} /> .zip
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${field} w-56`} value={bundleName} onChange={(e) => setBundleName(e.target.value)} placeholder="name (optional, local/<name>)" />
          <select
            value={bundleType}
            onChange={(e) => setBundleType(e.target.value as typeof bundleType)}
            className="bg-canvas border border-line rounded-[4px] px-1.5 py-[3px] text-[11.5px] text-fg outline-none"
          >
            <option value="auto">Type: detect</option>
            <option value="llm">Type: LLM</option>
            <option value="vlm">Type: VLM</option>
          </select>
          <button
            className={btnPrimary}
            disabled={!geniexReady || busy || bundlePath.trim() === ""}
            onClick={() => void importBundle(bundlePath, bundleName, bundleType === "auto" ? null : bundleType)}
          >
            Import bundle
          </button>
        </div>
        {!geniexReady && (
          <p className="text-[11px] text-warn">
            Needs the geniex CLI on Windows on Snapdragon. On this PC, download bundles for offline use from the AI Hub section and import them on the device.
          </p>
        )}
      </Block>
      </SnapdragonOnly>

      <Block title="Import GGUF (x64 Compat Engine)" icon={<FileUp size={14} className="text-muted" />}>
        <p className="text-muted leading-[1.5]">
          Copies a .gguf into the models folder after checking its header. Multimodal projectors (mmproj) next to a model are picked up automatically.
        </p>
        <div className="flex gap-1.5">
          <input className={`${field} flex-1`} value={ggufPath} onChange={(e) => setGgufPath(e.target.value)} placeholder="C:\models\Qwen3-4B-Q4_0.gguf" />
          <button className={btn} onClick={() => void browse("file", "Select a GGUF file", ["gguf"], setGgufPath)}>
            <FolderOpen size={12} /> Browse
          </button>
          <button className={btnPrimary} disabled={busy || ggufPath.trim() === ""} onClick={() => void importGguf(ggufPath)}>
            Import GGUF
          </button>
        </div>
        <button className={btn} onClick={() => void openModelsDir()}>
          <FolderOpen size={12} /> Open models folder
        </button>
      </Block>

      {pickError && <p className="text-[11.5px] text-warn">{pickError}</p>}
    </div>
  );
}
