import { Download, X } from "lucide-react";
import { updateErrorText } from "../lib/beginner";
import { useEngineUpdateStore } from "../stores/useEngineUpdateStore";
import { useStudioStore } from "../stores/useStudioStore";
import { useUpdateStore } from "../stores/useUpdateStore";
import { bigPrimary, Progress } from "./beginner/ui";
import { useBeginnerText } from "./beginner/useBeginnerText";

/**
 * Strip under the header of both modes while a newer version is waiting: of the app first,
 * then of the GenieX CLI. One at a time, because the app update ends the app.
 */
export function UpdateNotice() {
  const t = useBeginnerText();
  const simple = useStudioStore((s) => s.uiMode === "beginner");
  const streaming = useStudioStore((s) => s.isStreaming);
  const app = useUpdateStore();
  const engine = useEngineUpdateStore();

  const installing = app.phase === "installing" || engine.phase === "installing";
  const showApp = engine.phase !== "installing" && app.available && (!app.dismissed || app.phase === "installing");
  const showEngine = !showApp && engine.geniex?.newer && (!engine.dismissed || engine.phase === "installing");
  if (!showApp && !showEngine) return null;

  const view = showApp
    ? {
        title: simple ? t.updateFound(app.available!.version) : `Version ${app.available!.version} is available.`,
        note: simple ? t.updateRestart : "The app closes to install it and opens again.",
        button: simple ? t.installNow : "Install now",
        stage: app.stage,
        pct: app.pct,
        error: app.error,
        start: app.install,
        dismiss: app.dismiss,
      }
    : {
        title: simple ? t.engineFound(engine.geniex!.latest!) : `GenieX CLI ${engine.geniex!.latest} is available (installed: ${engine.geniex!.current}).`,
        note: simple ? t.engineNote : "Runs the official `geniex update`, which closes every running geniex process.",
        button: simple ? t.updateNow : "Update now",
        stage: engine.stage,
        pct: null,
        error: engine.error,
        start: engine.updateGeniex,
        dismiss: engine.dismiss,
      };
  const later = simple ? t.later : "Later";

  return (
    <div role="status" className="shrink-0 bg-[#12141A] border-b border-[#232734] px-4 py-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
      <div className="flex-1 basis-[240px] min-w-0">
        <div>
          {view.title} <span className="text-[#8B92A5]">{view.note}</span>
        </div>
        {view.error && (
          <div className="text-[13px] text-[#FBBF24] break-words">
            {simple ? updateErrorText(view.error, t) : `Update failed: ${view.error}`}
          </div>
        )}
      </div>
      {installing ? (
        <div className="w-[200px]">
          <Progress stage={view.stage} pct={view.pct} raw={!simple} />
        </div>
      ) : (
        <>
          <button
            className={bigPrimary}
            onClick={() => void view.start()}
            disabled={streaming || app.phase !== "idle" || engine.phase !== "idle"}
            title={streaming ? (simple ? t.updateAfterAnswer : "Available when the current run ends") : undefined}
          >
            <Download className="w-4 h-4" strokeWidth={1.6} />
            {view.button}
          </button>
          <button
            onClick={view.dismiss}
            aria-label={later}
            title={later}
            className="w-8 h-8 grid place-items-center rounded-[6px] text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </>
      )}
    </div>
  );
}
