import { Download, X } from "lucide-react";
import { updateErrorKo } from "../lib/beginner";
import { useStudioStore } from "../stores/useStudioStore";
import { useUpdateStore } from "../stores/useUpdateStore";
import { bigPrimary, Progress } from "./beginner/ui";

/** Strip under the header of both modes while a newer version is waiting. */
export function UpdateNotice() {
  const ko = useStudioStore((s) => s.uiMode === "beginner");
  const streaming = useStudioStore((s) => s.isStreaming);
  const { available, dismissed, phase, stage, pct, error, install, dismiss } = useUpdateStore();
  if (!available || (dismissed && phase !== "installing")) return null;

  return (
    <div role="status" className="shrink-0 bg-[#12141A] border-b border-[#232734] px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
      <div className="flex-1 basis-[240px] min-w-0">
        <div>
          {ko ? `새 버전 ${available.version}이 나왔습니다.` : `Version ${available.version} is available.`}{" "}
          <span className="text-[#8B92A5]">
            {ko ? "설치하는 동안 앱이 닫혔다가 다시 열립니다." : "The app closes to install it and opens again."}
          </span>
        </div>
        {error && <div className="text-[13px] text-[#FBBF24] break-words">{ko ? updateErrorKo(error) : `Update failed: ${error}`}</div>}
      </div>
      {phase === "installing" ? (
        <div className="w-[200px]">
          <Progress stage={stage} pct={pct} en={!ko} />
        </div>
      ) : (
        <>
          <button
            className={bigPrimary}
            onClick={() => void install()}
            disabled={streaming || phase !== "idle"}
            title={streaming ? (ko ? "답변이 끝난 뒤에 설치할 수 있습니다" : "Available when the current run ends") : undefined}
          >
            <Download className="w-4 h-4" strokeWidth={1.6} />
            {ko ? "지금 설치" : "Install now"}
          </button>
          <button
            onClick={dismiss}
            aria-label={ko ? "나중에" : "Later"}
            title={ko ? "나중에" : "Later"}
            className="w-8 h-8 grid place-items-center rounded-[6px] text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </>
      )}
    </div>
  );
}
