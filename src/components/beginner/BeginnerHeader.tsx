import { ChevronRight, Lock, Menu, Wrench } from "lucide-react";
import { modelTitle } from "../../lib/beginner";
import { chatText } from "../../lib/chatText";
import { useStudioStore } from "../../stores/useStudioStore";
import { useBeginnerText } from "./useBeginnerText";
import { useSetupStage } from "./useSetupStage";

export function BeginnerHeader() {
  const { models, activeModelId, setActiveTab, setUiMode, openPane, togglePane, isStreaming, document: doc, library, activeTab, target, uiMode, language } = useStudioStore();
  const t = useBeginnerText();
  const ready = useSetupStage() === "ready";
  const local = (doc || library || activeTab === "library") && target !== "remote";

  return (
    <header className="h-12 shrink-0 bg-rail border-b border-line px-3 flex items-center gap-3 select-none">
      <button
        aria-label={t.menu}
        title={t.menu}
        aria-expanded={openPane === "explorer"}
        onClick={() => togglePane("explorer")}
        className="md:hidden w-8 h-8 grid place-items-center rounded-[6px] text-muted hover:bg-raised hover:text-fg cursor-pointer"
      >
        <Menu className="w-4.5 h-4.5" strokeWidth={1.6} />
      </button>
      <span className="font-semibold text-[14px] whitespace-nowrap">GenieX Studio</span>
      <button
        onClick={() => setActiveTab("models")}
        title={t.changeModel}
        className="min-w-0 h-8 px-3 rounded-[6px] border border-line bg-pane hover:bg-raised text-[13px] flex items-center gap-1.5 cursor-pointer"
      >
        <span className="text-muted shrink-0 hidden sm:inline">{t.model}</span>
        <span className="truncate">{ready ? modelTitle(models, activeModelId) : t.noModel}</span>
        <ChevronRight className="w-3.5 h-3.5 shrink-0 text-muted" strokeWidth={1.6} />
      </button>
      {local && (
        <span className="ml-auto min-w-0 hidden sm:flex items-center gap-1.5 text-[13px] text-ok">
          <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
          <span className="truncate">{chatText(uiMode, language).documentLocal}</span>
        </span>
      )}
      <button
        onClick={() => setUiMode("expert")}
        disabled={isStreaming}
        title={isStreaming ? t.afterAnswer : t.expertTitle}
        className={`${local ? "max-sm:ml-auto" : "ml-auto"} h-8 px-3 rounded-[6px] border border-line text-muted hover:text-fg hover:bg-raised text-[13px] whitespace-nowrap flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed`}
      >
        <Wrench className="w-3.5 h-3.5" strokeWidth={1.6} />
        {t.expertMode}
      </button>
    </header>
  );
}
