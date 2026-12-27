import { useEffect } from "react";
import { ActivityRail } from "./components/ActivityRail";
import { ArenaView } from "./components/ArenaView";
import { ChatPlayground } from "./components/ChatPlayground";
import { CloudByomView } from "./components/CloudByomView";
import { ConsoleDrawer } from "./components/ConsoleDrawer";
import { ExplorerPane } from "./components/ExplorerPane";
import { InspectorPane } from "./components/InspectorPane";
import { RuntimeSetupModal } from "./components/RuntimeSetupModal";
import { ModelStoreView } from "./components/ModelStoreView";
import { StatusBar } from "./components/StatusBar";
import { TitleBar } from "./components/TitleBar";
import { useTelemetryPolling } from "./lib/useTelemetryPolling";
import { useStudioStore } from "./stores/useStudioStore";
import type { WorkbenchTab } from "./types/studio";

const TABS: { id: WorkbenchTab; label: string }[] = [
  { id: "chat", label: "Playground.chat" },
  { id: "arena", label: "Arena_Bench.cmp" },
  { id: "models", label: "AIHub_Registry.json" },
  { id: "cloud", label: "Cloud_Jobs.qai" },
];

export function App() {
  const { activeTab, setActiveTab, init } = useStudioStore();

  useEffect(() => {
    void init();
  }, [init]);
  useTelemetryPolling();

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0C0D10] text-[#E5E7EB] overflow-hidden">
      <TitleBar />

      <div className="flex-1 min-h-0 flex">
        <ActivityRail />
        <ExplorerPane />

        {/* Center Editor + Docked Console Drawer */}
        <section className="flex-1 min-w-0 min-h-0 flex flex-col border-r border-[#232734]">
          <div className="h-[34px] shrink-0 bg-[#090A0D] border-b border-[#232734] px-2 flex items-center gap-1 overflow-x-auto">
            {TABS.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setActiveTab(t.id)}
                  className={`px-3 py-1 rounded-t-[4px] border text-[12px] whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-[#0C0D10] text-[#E5E7EB] border-[#232734] border-b-[#0C0D10]"
                      : "bg-transparent text-[#8B92A5] border-transparent hover:text-[#E5E7EB]"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 min-h-0 flex flex-col">
            {activeTab === "chat" && <ChatPlayground />}
            {activeTab === "arena" && <ArenaView />}
            {activeTab === "models" && <ModelStoreView />}
            {activeTab === "cloud" && <CloudByomView />}
          </div>

          <ConsoleDrawer />
        </section>

        <InspectorPane />
      </div>

      <StatusBar />
      <RuntimeSetupModal />
    </div>
  );
}

export default App;
