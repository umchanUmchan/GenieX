import { useEffect, useRef } from "react";
import { ActivityRail } from "./components/ActivityRail";
import { ArenaView } from "./components/ArenaView";
import { BeginnerHeader } from "./components/beginner/BeginnerHeader";
import { BeginnerModels } from "./components/beginner/BeginnerModels";
import { BeginnerSettings } from "./components/beginner/BeginnerSettings";
import { BeginnerSidebar } from "./components/beginner/BeginnerSidebar";
import { ChatPlayground } from "./components/ChatPlayground";
import { CloudByomView } from "./components/CloudByomView";
import { ConsoleDrawer } from "./components/ConsoleDrawer";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ExplorerPane } from "./components/ExplorerPane";
import { InspectorPane } from "./components/InspectorPane";
import { LibraryView } from "./components/library/LibraryView";
import { RuntimeSetupModal } from "./components/RuntimeSetupModal";
import { MonitorWindow } from "./components/MonitorWindow";
import { ModelStoreView } from "./components/ModelStoreView";
import { StatusBar } from "./components/StatusBar";
import { TitleBar } from "./components/TitleBar";
import { UpdateNotice } from "./components/UpdateNotice";
import { applyTheme } from "./lib/theme";
import { useTelemetryPolling } from "./lib/useTelemetryPolling";
import { useEngineUpdateStore } from "./stores/useEngineUpdateStore";
import { useStudioStore } from "./stores/useStudioStore";
import { useTelemetryStore } from "./stores/useTelemetryStore";
import { useUpdateStore } from "./stores/useUpdateStore";
import type { WorkbenchTab } from "./types/studio";

const TABS: { id: WorkbenchTab; label: string }[] = [
  { id: "chat", label: "Playground.chat" },
  { id: "library", label: "My_Docs.search" },
  { id: "arena", label: "Arena_Bench.cmp" },
  { id: "models", label: "AIHub_Registry.json" },
  { id: "cloud", label: "Cloud_Jobs.qai" },
];

export function App() {
  const { activeTab, setActiveTab, init, openPane, closePane, uiMode, language, theme, setSetupOpen } = useStudioStore();
  const setMonitor = useTelemetryStore((s) => s.setMonitor);
  const beginner = uiMode === "beginner";

  useEffect(() => {
    void init();
  }, [init]);
  useEffect(() => {
    const { loadVersion, check } = useUpdateStore.getState();
    void loadVersion();
    // A development build has nothing to update.
    if (!import.meta.env.DEV && useStudioStore.getState().autoUpdateCheck) {
      void check(true);
      void useEngineUpdateStore.getState().check(true);
    }
  }, []);
  // Tells screen readers and the font fallback which language the screen is in.
  useEffect(() => {
    document.documentElement.lang = beginner ? language : "en";
  }, [beginner, language]);
  useEffect(() => applyTheme(theme), [theme]);
  useTelemetryPolling();

  // With Tauri's drop handler off, a file or link dropped outside a drop zone would make the
  // webview navigate to it.
  useEffect(() => {
    const block = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.some((t) => t === "Files" || t === "text/uri-list")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  useEffect(() => {
    if (!openPane) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePane();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPane, closePane]);

  // These views are mounted on first visit and then only hidden, so a running arena or bench,
  // the chat draft and the cloud job list survive a tab switch. The store view keeps its state
  // in useModelStore and rescans on every visit, so it may unmount.
  const visited = useRef(new Set<WorkbenchTab>());
  visited.current.add(activeTab);
  const kept = (tab: WorkbenchTab, view: React.ReactNode) =>
    visited.current.has(tab) && (
      <div className={activeTab === tab ? "contents" : "hidden"}>
        <ErrorBoundary name={tab}>{view}</ErrorBoundary>
      </div>
    );

  return (
    <div className="h-screen w-screen flex flex-col bg-canvas text-fg overflow-hidden">
      {beginner ? <BeginnerHeader /> : <TitleBar />}
      <ErrorBoundary name="update notice" className="shrink-0">
        <UpdateNotice />
      </ErrorBoundary>

      <div className="flex-1 min-h-0 flex">
        {!beginner && <ActivityRail />}
        <ErrorBoundary key={`side-${uiMode}`} name="sidebar" className="w-[220px] shrink-0">
          {beginner ? <BeginnerSidebar /> : <ExplorerPane />}
        </ErrorBoundary>

        {/* Center Editor + Docked Console Drawer. Shared by both modes, so a switch keeps the chat draft. */}
        <section className="flex-1 min-w-0 min-h-0 flex flex-col border-r border-line">
          {!beginner && (
          <div className="h-[34px] shrink-0 bg-rail border-b border-line px-2 flex items-center gap-1 overflow-x-auto">
            {TABS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setActiveTab(t.id)}
                  className={`px-3 py-1 rounded-t-[4px] border text-[12px] whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-canvas text-fg border-line border-b-canvas"
                      : "bg-transparent text-muted border-transparent hover:text-fg"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
          )}

          <div className="flex-1 min-h-0 flex flex-col">
            {kept("chat", <ChatPlayground />)}
            {kept("arena", <ArenaView />)}
            {activeTab === "library" && (
              <ErrorBoundary name="library">
                <LibraryView />
              </ErrorBoundary>
            )}
            {activeTab === "models" && (
              <ErrorBoundary key={`models-${uiMode}`} name="models">
                {beginner ? <BeginnerModels /> : <ModelStoreView />}
              </ErrorBoundary>
            )}
            {activeTab === "settings" && (
              <ErrorBoundary name="settings">
                <BeginnerSettings />
              </ErrorBoundary>
            )}
            {kept("cloud", <CloudByomView />)}
          </div>

          {!beginner && (
            <ErrorBoundary name="console" className="shrink-0">
              <ConsoleDrawer />
            </ErrorBoundary>
          )}
        </section>

        {!beginner && (
          <ErrorBoundary name="inspector" className="w-[292px] shrink-0">
            <InspectorPane />
          </ErrorBoundary>
        )}
        {openPane && (
          <div
            aria-hidden
            onClick={closePane}
            className={`fixed right-0 z-30 bg-black/50 ${beginner ? "left-0 top-12 bottom-0" : "left-[46px] top-10 bottom-6"} ${
              openPane === "explorer" ? "md:hidden" : "xl:hidden"
            }`}
          />
        )}
      </div>

      {!beginner && <StatusBar />}
      {!beginner && (
        <ErrorBoundary name="runtime setup" variant="overlay" onClose={() => setSetupOpen(false)}>
          <RuntimeSetupModal />
        </ErrorBoundary>
      )}
      {!beginner && (
        <ErrorBoundary name="monitor" variant="overlay" onClose={() => setMonitor(null)}>
          <MonitorWindow />
        </ErrorBoundary>
      )}
    </div>
  );
}

export default App;
