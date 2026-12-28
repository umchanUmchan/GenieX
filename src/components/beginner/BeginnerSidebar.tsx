import { Box, MessageSquare, Plus, Settings, Trash2 } from "lucide-react";
import { useState } from "react";
import { useStudioStore } from "../../stores/useStudioStore";
import type { WorkbenchTab } from "../../types/studio";
import { bigPlain } from "./ui";

const PAGES: { id: WorkbenchTab; label: string; Icon: typeof MessageSquare }[] = [
  { id: "chat", label: "대화", Icon: MessageSquare },
  { id: "models", label: "모델", Icon: Box },
  { id: "settings", label: "설정", Icon: Settings },
];

export function BeginnerSidebar() {
  const { activeTab, setActiveTab, openPane, sessions, activeSessionId, openSession, deleteSession, newSession, isStreaming } =
    useStudioStore();
  const [confirming, setConfirming] = useState<string | null>(null);

  return (
    <aside
      aria-label="메뉴"
      className={`${
        openPane === "explorer" ? "flex fixed left-0 top-12 bottom-0 z-40 shadow-2xl md:static md:shadow-none" : "hidden md:flex"
      } w-[232px] shrink-0 bg-[#12141A] border-r border-[#232734] flex-col min-h-0`}
    >
      <nav aria-label="화면 선택" className="p-2 space-y-1">
        {PAGES.map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            aria-current={activeTab === id ? "page" : undefined}
            className={`w-full h-9 px-3 rounded-[6px] flex items-center gap-2.5 text-[14px] cursor-pointer ${
              activeTab === id ? "bg-[#232734] text-[#E5E7EB] font-semibold" : "text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB]"
            }`}
          >
            <Icon className="w-4 h-4" strokeWidth={1.6} />
            {label}
          </button>
        ))}
      </nav>

      <div className="px-2 pb-2 pt-1 border-t border-[#232734] flex-1 min-h-0 flex flex-col">
        <button className={`${bigPlain} w-full my-2 shrink-0`} disabled={isStreaming} onClick={newSession}>
          <Plus className="w-4 h-4" strokeWidth={1.6} />
          새 대화
        </button>
        <div className="px-2 py-1 text-[12.5px] text-[#8B92A5]">지난 대화</div>
        <div className="flex-1 overflow-y-auto space-y-0.5">
          {sessions.length === 0 && <div className="px-2 py-1 text-[13px] text-[#8B92A5]">아직 없습니다</div>}
          {sessions.map((s) => {
            const locked = isStreaming && s.id === activeSessionId;
            return confirming === s.id ? (
              <div key={s.id} className="px-2 py-1.5 rounded-[6px] bg-[#181B23] text-[13px] flex items-center gap-2">
                <span className="flex-1">삭제할까요?</span>
                <button
                  className="text-[#F87171] hover:underline cursor-pointer"
                  onClick={() => {
                    setConfirming(null);
                    void deleteSession(s.id);
                  }}
                >
                  삭제
                </button>
                <button className="text-[#8B92A5] hover:text-[#E5E7EB] cursor-pointer" onClick={() => setConfirming(null)}>
                  취소
                </button>
              </div>
            ) : (
              <div
                key={s.id}
                className={`rounded-[6px] flex items-center ${s.id === activeSessionId ? "bg-[#181B23]" : "hover:bg-[#181B23]"}`}
              >
                <button
                  onClick={() => void openSession(s.id)}
                  disabled={isStreaming}
                  title={s.title}
                  className="flex-1 min-w-0 h-8 px-2 text-left truncate text-[13px] cursor-pointer disabled:cursor-not-allowed"
                >
                  {s.title}
                </button>
                <button
                  aria-label={`${s.title} 삭제`}
                  title="삭제"
                  disabled={locked}
                  onClick={() => setConfirming(s.id)}
                  className="w-8 h-8 grid place-items-center text-[#8B92A5] hover:text-[#F87171] cursor-pointer disabled:opacity-45"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
