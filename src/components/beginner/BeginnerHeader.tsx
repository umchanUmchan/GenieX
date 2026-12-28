import { ChevronRight, Menu, Wrench } from "lucide-react";
import { modelTitle } from "../../lib/beginner";
import { useStudioStore } from "../../stores/useStudioStore";
import { useBeginnerText } from "./useBeginnerText";
import { useSetupStage } from "./useSetupStage";

export function BeginnerHeader() {
  const { models, activeModelId, setActiveTab, setUiMode, openPane, togglePane, isStreaming } = useStudioStore();
  const t = useBeginnerText();
  const ready = useSetupStage() === "ready";

  return (
    <header className="h-12 shrink-0 bg-[#090A0D] border-b border-[#232734] px-3 flex items-center gap-3 select-none">
      <button
        aria-label={t.menu}
        title={t.menu}
        aria-expanded={openPane === "explorer"}
        onClick={() => togglePane("explorer")}
        className="md:hidden w-8 h-8 grid place-items-center rounded-[6px] text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB] cursor-pointer"
      >
        <Menu className="w-4.5 h-4.5" strokeWidth={1.6} />
      </button>
      <span className="font-semibold text-[14px] whitespace-nowrap">GenieX Studio</span>
      <button
        onClick={() => setActiveTab("models")}
        title={t.changeModel}
        className="min-w-0 h-8 px-3 rounded-[6px] border border-[#232734] bg-[#12141A] hover:bg-[#181B23] text-[13px] flex items-center gap-1.5 cursor-pointer"
      >
        <span className="text-[#8B92A5] shrink-0 hidden sm:inline">{t.model}</span>
        <span className="truncate">{ready ? modelTitle(models, activeModelId) : t.noModel}</span>
        <ChevronRight className="w-3.5 h-3.5 shrink-0 text-[#8B92A5]" strokeWidth={1.6} />
      </button>
      <button
        onClick={() => setUiMode("expert")}
        disabled={isStreaming}
        title={isStreaming ? t.afterAnswer : t.expertTitle}
        className="ml-auto h-8 px-3 rounded-[6px] border border-[#232734] text-[#8B92A5] hover:text-[#E5E7EB] hover:bg-[#181B23] text-[13px] whitespace-nowrap flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
      >
        <Wrench className="w-3.5 h-3.5" strokeWidth={1.6} />
        {t.expertMode}
      </button>
    </header>
  );
}
