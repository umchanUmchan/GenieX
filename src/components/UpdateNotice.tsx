import { Download, X } from "lucide-react";
import { updateErrorText } from "../lib/beginner";
import { useStudioStore } from "../stores/useStudioStore";
import { useUpdateStore } from "../stores/useUpdateStore";
import { bigPrimary, Progress } from "./beginner/ui";
import { useBeginnerText } from "./beginner/useBeginnerText";

/** Strip under the header of both modes while a newer version is waiting. */
export function UpdateNotice() {
  const t = useBeginnerText();
  const simple = useStudioStore((s) => s.uiMode === "beginner");
  const streaming = useStudioStore((s) => s.isStreaming);
  const { available, dismissed, phase, stage, pct, error, install, dismiss } = useUpdateStore();
  if (!available || (dismissed && phase !== "installing")) return null;

  return (
    <div role="status" className="shrink-0 bg-[#12141A] border-b border-[#232734] px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
      <div className="flex-1 basis-[240px] min-w-0">
        <div>
          {simple ? t.updateFound(available.version) : `Version ${available.version} is available.`}{" "}
          <span className="text-[#8B92A5]">
            {simple ? t.updateRestart : "The app closes to install it and opens again."}
          </span>
        </div>
        {error && <div className="text-[13px] text-[#FBBF24] break-words">{simple ? updateErrorText(error, t) : `Update failed: ${error}`}</div>}
      </div>
      {phase === "installing" ? (
        <div className="w-[200px]">
          <Progress stage={stage} pct={pct} raw={!simple} />
        </div>
      ) : (
        <>
          <button
            className={bigPrimary}
            onClick={() => void install()}
            disabled={streaming || phase !== "idle"}
            title={streaming ? (simple ? t.updateAfterAnswer : "Available when the current run ends") : undefined}
          >
            <Download className="w-4 h-4" strokeWidth={1.6} />
            {simple ? t.installNow : "Install now"}
          </button>
          <button
            onClick={dismiss}
            aria-label={simple ? t.later : "Later"}
            title={simple ? t.later : "Later"}
            className="w-8 h-8 grid place-items-center rounded-[6px] text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </>
      )}
    </div>
  );
}
