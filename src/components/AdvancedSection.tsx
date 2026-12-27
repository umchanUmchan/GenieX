import { Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { advancedGet, advancedSet, pickPath } from "../lib/tauri";
import { useStudioStore } from "../stores/useStudioStore";
import type { AdvancedOptions } from "../types/studio";

const EMPTY: AdvancedOptions = {
  qairtLib: null,
  hexMmSelect: null,
  hexMmFwht: null,
  hexFaSelect: null,
  hexagonDevices: null,
};

const SELECTORS = [
  { v: "", label: "inherit" },
  { v: "0", label: "0 · off" },
  { v: "1", label: "1 · HVX" },
  { v: "2", label: "2 · FP16 HMX" },
  { v: "3", label: "3 · W8A8 HMX" },
];

const sel =
  "bg-[#0C0D10] border border-[#232734] rounded-[4px] px-1.5 py-0.5 text-[11px] text-[#E5E7EB] max-w-[120px]";

/** Power-user flags of `geniex serve`. Process-wide, so applying restarts the local server. */
export function AdvancedSection() {
  const { appendLog, target } = useStudioStore();
  const [opts, setOpts] = useState<AdvancedOptions>(EMPTY);
  const [saved, setSaved] = useState<AdvancedOptions>(EMPTY);
  const [preview, setPreview] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    advancedGet()
      .then((v) => {
        setOpts(v.options);
        setSaved(v.options);
        setPreview(v.preview);
      })
      .catch(() => setUnavailable(true));
  }, []);

  const dirty = JSON.stringify(opts) !== JSON.stringify(saved);
  const num = (v: string): number | null => (v === "" ? null : parseInt(v, 10));

  async function apply() {
    setBusy(true);
    setMsg(null);
    try {
      const v = await advancedSet(opts);
      setOpts(v.options);
      setSaved(v.options);
      setPreview(v.preview);
      setMsg({
        ok: true,
        text: v.restarted
          ? "Saved. geniex serve was stopped and restarts with these flags on the next request (right away while Remote Host is sharing)."
          : "Saved. Applies the next time geniex serve starts.",
      });
      appendLog("geniex", "Advanced serve options updated");
    } catch (e) {
      setMsg({ ok: false, text: String(e).replace(/^Error: /, "") });
    } finally {
      setBusy(false);
    }
  }

  async function browse() {
    try {
      const p = await pickPath("folder", "QAIRT SDK or QNN library folder");
      if (p) setOpts({ ...opts, qairtLib: p });
    } catch (e) {
      setMsg({ ok: false, text: String(e).replace(/^Error: /, "") });
    }
  }

  if (unavailable) return null;

  return (
    <div className="p-3 border-b border-[#232734] space-y-2 text-[12px]">
      <div className="text-[11px] text-[#8B92A5] font-semibold flex items-center gap-1.5">
        <Wrench className="w-3.5 h-3.5" strokeWidth={1.6} />
        ADVANCED · GENIEX SERVE
      </div>
      <div className="text-[11px] text-[#8B92A5] leading-snug">
        Hexagon kernel selectors and QAIRT path are process-wide: they apply when{" "}
        <span className="font-mono-tabular">geniex serve</span> next starts
        {target === "wos" ? "" : " (WoS target)"}. Untested on Snapdragon hardware from this PC.
      </div>

      {(
        [
          ["Matmul engine", "hexMmSelect"],
          ["Flash attention", "hexFaSelect"],
        ] as const
      ).map(([label, key]) => (
        <label key={key} className="flex justify-between items-center gap-2">
          <span className="text-[#8B92A5]">{label}</span>
          <select
            value={opts[key] === null ? "" : String(opts[key])}
            onChange={(e) => setOpts({ ...opts, [key]: num(e.target.value) })}
            className={sel}
          >
            {SELECTORS.map((o) => (
              <option key={o.v} value={o.v}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ))}
      <label className="flex justify-between items-center gap-2">
        <span className="text-[#8B92A5]" title="Fast Walsh-Hadamard transform for the W8A8 path">
          Matmul FWHT
        </span>
        <select
          value={opts.hexMmFwht === null ? "" : String(opts.hexMmFwht)}
          onChange={(e) => setOpts({ ...opts, hexMmFwht: num(e.target.value) })}
          className={sel}
        >
          <option value="">inherit</option>
          <option value="0">0 · off</option>
          <option value="1">1 · on</option>
        </select>
      </label>
      <label className="flex justify-between items-center gap-2">
        <span className="text-[#8B92A5]" title="GGML_HEXAGON_DEVICES + --compute HTP0,HTP1,...">
          Hexagon devices
        </span>
        <select
          value={opts.hexagonDevices === null ? "" : String(opts.hexagonDevices)}
          onChange={(e) => setOpts({ ...opts, hexagonDevices: num(e.target.value) })}
          className={sel}
        >
          <option value="">default (1)</option>
          <option value="2">2</option>
          <option value="3">3</option>
          <option value="4">4</option>
        </select>
      </label>
      <div className="space-y-1">
        <div className="flex justify-between text-[#8B92A5]">
          <span>QAIRT library (--qairt-lib)</span>
          <button
            onClick={() => void browse()}
            className="text-[#38BDF8] hover:underline cursor-pointer"
          >
            Browse
          </button>
        </div>
        <input
          value={opts.qairtLib ?? ""}
          onChange={(e) => setOpts({ ...opts, qairtLib: e.target.value || null })}
          placeholder="default (GenieX runtime)"
          spellCheck={false}
          className="w-full bg-[#0C0D10] border border-[#232734] rounded-[4px] px-2 py-1 text-[11px] font-mono-tabular text-[#E5E7EB] placeholder:text-[#8B92A5]/60"
        />
      </div>

      {preview && (
        <pre className="m-0 p-2 rounded-[4px] bg-[#0C0D10] border border-[#232734] text-[10.5px] font-mono-tabular text-[#8B92A5] whitespace-pre-wrap break-all">
          {preview}
        </pre>
      )}
      <div className="flex items-center gap-2">
        <button
          onClick={() => void apply()}
          disabled={busy || !dirty}
          className="px-2.5 py-1 rounded-[4px] border border-[#232734] bg-[#181B23] hover:bg-[#232734] text-[#E5E7EB] text-[11.5px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
        >
          Apply
        </button>
        <button
          onClick={() => setOpts(EMPTY)}
          disabled={busy}
          className="text-[11px] text-[#8B92A5] hover:text-[#E5E7EB] cursor-pointer disabled:opacity-45"
        >
          Reset to defaults
        </button>
      </div>
      {msg && <div className={`text-[11px] ${msg.ok ? "text-[#34D399]" : "text-[#E31837]"}`}>{msg.text}</div>}
    </div>
  );
}
