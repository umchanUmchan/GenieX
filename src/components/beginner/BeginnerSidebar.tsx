import { Box, FolderSearch, MessageSquare, Plus, Settings, Trash2 } from "lucide-react";
import { useState } from "react";
import { useStudioStore } from "../../stores/useStudioStore";
import type { WorkbenchTab } from "../../types/studio";
import { bigPlain } from "./ui";
import { useBeginnerText } from "./useBeginnerText";

const PAGES: { id: WorkbenchTab; label: "chat" | "library" | "models" | "settings"; Icon: typeof MessageSquare }[] = [
  { id: "chat", label: "chat", Icon: MessageSquare },
  { id: "library", label: "library", Icon: FolderSearch },
  { id: "models", label: "models", Icon: Box },
  { id: "settings", label: "settings", Icon: Settings },
];

export function BeginnerSidebar() {
  const t = useBeginnerText();
  const { activeTab, setActiveTab, openPane, sessions, activeSessionId, openSession, deleteSession, newSession, isStreaming } =
    useStudioStore();
  const [confirming, setConfirming] = useState<string | null>(null);

  return (
    <aside
      aria-label={t.menu}
      className={`${
        openPane === "explorer" ? "flex fixed left-0 top-12 bottom-0 z-40 shadow-2xl md:static md:shadow-none" : "hidden md:flex"
      } w-[232px] shrink-0 bg-pane border-r border-line flex-col min-h-0`}
    >
      <nav aria-label={t.pages} className="p-2 space-y-1">
        {PAGES.map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setActiveTab(id)}
            aria-current={activeTab === id ? "page" : undefined}
            className={`w-full h-9 px-3 rounded-[6px] flex items-center gap-2.5 text-[14px] cursor-pointer ${
              activeTab === id ? "bg-line text-fg font-semibold" : "text-muted hover:bg-raised hover:text-fg"
            }`}
          >
            <Icon className="w-4 h-4" strokeWidth={1.6} />
            {t[label]}
          </button>
        ))}
      </nav>

      <div className="px-2 pb-2 pt-1 border-t border-line flex-1 min-h-0 flex flex-col">
        <button className={`${bigPlain} w-full my-2 shrink-0`} disabled={isStreaming} onClick={newSession}>
          <Plus className="w-4 h-4" strokeWidth={1.6} />
          {t.newChat}
        </button>
        <div className="px-2 py-1 text-[12.5px] text-muted">{t.history}</div>
        <div className="flex-1 overflow-y-auto space-y-0.5">
          {sessions.length === 0 && <div className="px-2 py-1 text-[13px] text-muted">{t.noHistory}</div>}
          {sessions.map((s) => {
            const locked = isStreaming && s.id === activeSessionId;
            return confirming === s.id ? (
              <div key={s.id} className="px-2 py-1.5 rounded-[6px] bg-raised text-[13px] flex items-center gap-2">
                <span className="flex-1">{t.confirmDelete}</span>
                <button
                  className="text-danger hover:underline cursor-pointer"
                  onClick={() => {
                    setConfirming(null);
                    void deleteSession(s.id);
                  }}
                >
                  {t.remove}
                </button>
                <button className="text-muted hover:text-fg cursor-pointer" onClick={() => setConfirming(null)}>
                  {t.cancel}
                </button>
              </div>
            ) : (
              <div
                key={s.id}
                className={`rounded-[6px] flex items-center ${s.id === activeSessionId ? "bg-raised" : "hover:bg-raised"}`}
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
                  aria-label={t.removeChat(s.title)}
                  title={t.remove}
                  disabled={locked}
                  onClick={() => setConfirming(s.id)}
                  className="w-8 h-8 grid place-items-center text-muted hover:text-danger cursor-pointer disabled:opacity-45"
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
