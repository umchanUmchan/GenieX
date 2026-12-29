import type { ReactNode } from "react";
import { snapdragonGate, type Gate } from "../lib/platform";
import { useStudioStore } from "../stores/useStudioStore";

export function useSnapdragonGate(): Gate {
  const hardware = useStudioStore((s) => s.hardware);
  const show = useStudioStore((s) => s.showUnsupported);
  return snapdragonGate(hardware, show);
}

export const snapdragonOnlyText = (ko: boolean) => (ko ? "스냅드래곤 전용" : "Snapdragon only");

/** Left out on other PCs, or greyed out and unusable when the user asked to see it. */
export function SnapdragonOnly({ children }: { children: ReactNode }) {
  const gate = useSnapdragonGate();
  const ko = useStudioStore((s) => s.language === "ko");
  if (gate === "show") return <>{children}</>;
  if (gate === "hide") return null;
  return (
    <div>
      <div className="px-3 pt-2 pb-1">
        <span className="px-1.5 py-[1px] rounded-[3px] border border-warn text-[11px] text-warn">{snapdragonOnlyText(ko)}</span>
      </div>
      <fieldset disabled className="min-w-0 opacity-50">
        {children}
      </fieldset>
    </div>
  );
}
