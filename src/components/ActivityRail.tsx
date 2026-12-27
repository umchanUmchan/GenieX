import { BarChart2, Box, Cloud, MessageSquare, PanelLeft, SlidersHorizontal } from "lucide-react";
import { useStudioStore } from "../stores/useStudioStore";
import type { WorkbenchTab } from "../types/studio";

const RAIL_ITEMS: { id: WorkbenchTab; label: string; Icon: typeof MessageSquare }[] = [
  { id: "chat", label: "Playground", Icon: MessageSquare },
  { id: "arena", label: "A/B Arena & Bench", Icon: BarChart2 },
  { id: "models", label: "AI Hub Store", Icon: Box },
  { id: "cloud", label: "Cloud BYOM", Icon: Cloud },
];

export function ActivityRail() {
  const { activeTab, setActiveTab, openPane, togglePane } = useStudioStore();
  const paneButton = (open: boolean) =>
    `w-[34px] h-[34px] rounded-[6px] place-items-center cursor-pointer transition-colors ${
      open ? "bg-[#181B23] text-[#38BDF8]" : "text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB]"
    }`;

  return (
    <nav
      aria-label="Activity Bar"
      className="w-[46px] shrink-0 bg-[#090A0D] border-r border-[#232734] flex flex-col items-center py-2 gap-1.5"
    >
      {/* Only shown while the window is too narrow for the docked panes. */}
      <button
        title="Sessions & models"
        aria-expanded={openPane === "explorer"}
        onClick={() => togglePane("explorer")}
        className={`grid md:hidden ${paneButton(openPane === "explorer")}`}
      >
        <PanelLeft className="w-4 h-4" strokeWidth={1.6} />
      </button>
      {RAIL_ITEMS.map(({ id, label, Icon }) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            title={label}
            onClick={() => setActiveTab(id)}
            className={`relative w-[34px] h-[34px] rounded-[6px] grid place-items-center cursor-pointer transition-colors ${
              active
                ? "bg-[#181B23] text-[#E5E7EB]"
                : "text-[#8B92A5] hover:bg-[#181B23] hover:text-[#E5E7EB]"
            }`}
          >
            {active && (
              <span className="absolute -left-[6px] top-[7px] bottom-[7px] w-[2px] bg-[#E31837] rounded-r" />
            )}
            <Icon className="w-4 h-4" strokeWidth={1.6} />
          </button>
        );
      })}
      <button
        title="Runtime Inspector & settings"
        aria-expanded={openPane === "inspector"}
        onClick={() => togglePane("inspector")}
        className={`mt-auto grid xl:hidden ${paneButton(openPane === "inspector")}`}
      >
        <SlidersHorizontal className="w-4 h-4" strokeWidth={1.6} />
      </button>
    </nav>
  );
}
