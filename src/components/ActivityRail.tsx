import { BarChart2, Box, Cloud, MessageSquare } from "lucide-react";
import { useStudioStore } from "../stores/useStudioStore";
import type { WorkbenchTab } from "../types/studio";

const RAIL_ITEMS: { id: WorkbenchTab; label: string; Icon: typeof MessageSquare }[] = [
  { id: "chat", label: "Playground", Icon: MessageSquare },
  { id: "arena", label: "A/B Arena & Bench", Icon: BarChart2 },
  { id: "models", label: "AI Hub Store", Icon: Box },
  { id: "cloud", label: "Cloud BYOM", Icon: Cloud },
];

export function ActivityRail() {
  const { activeTab, setActiveTab } = useStudioStore();

  return (
    <nav
      aria-label="Activity Bar"
      className="w-[46px] shrink-0 bg-[#090A0D] border-r border-[#232734] flex flex-col items-center py-2 gap-1.5"
    >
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
    </nav>
  );
}
