import { LoaderCircle } from "lucide-react";
import { stageText } from "../../lib/beginner";
import { useInstallStore, type InstallKind } from "../../stores/useInstallStore";
import { useBeginnerText } from "./useBeginnerText";

const base =
  "min-h-9 px-3.5 py-1.5 rounded-[6px] text-[13.5px] inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed";
export const bigPrimary = `${base} bg-[#E31837] hover:bg-[#c91530] text-white font-semibold`;
export const bigPlain = `${base} border border-[#343A4D] bg-[#181B23] hover:bg-[#232734] text-[#E5E7EB]`;
export const card = "border border-[#232734] rounded-[8px] bg-[#12141A] p-4";

/** `raw` shows the stage as the workbench names it. */
export function Progress({ stage, pct, raw }: { stage: string; pct: number | null; raw?: boolean }) {
  const t = useBeginnerText();
  return (
    <div className="space-y-1.5" role="status">
      <div className="h-1.5 bg-[#232734] rounded-full overflow-hidden">
        <div
          className={`h-full bg-[#38BDF8] ${pct === null ? "w-1/3 animate-pulse" : ""}`}
          style={pct === null ? undefined : { width: `${pct}%` }}
        />
      </div>
      <div className="text-[13px] text-[#8B92A5] flex items-center gap-1.5">
        <LoaderCircle className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
        {raw ? `${stage}${pct === null ? "" : ` ${pct}%`}` : stageText(stage, pct, t)}
      </div>
    </div>
  );
}

/** Download button of a helper program, with its progress and its last error. */
export function InstallButton({ kind, label }: { kind: InstallKind; label: string }) {
  const t = useBeginnerText();
  const { busy, stage, pct, error, install } = useInstallStore();
  if (busy === kind) return <Progress stage={stage} pct={pct} />;
  return (
    <div className="space-y-2">
      <button className={bigPrimary} disabled={busy !== null} onClick={() => void install(kind)}>
        {label}
      </button>
      {error?.kind === kind && (
        <p className="text-[13px] text-[#FBBF24] break-words">{t.installFailed(error.text)}</p>
      )}
    </div>
  );
}
