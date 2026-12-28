import { ChevronDown, ChevronUp, Terminal } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStudioStore } from "../stores/useStudioStore";

export function ConsoleDrawer() {
  const { logs, drawerCollapsed, toggleDrawer } = useStudioStore();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!drawerCollapsed && endRef.current) {
      endRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs, drawerCollapsed]);

  return (
    <section
      className={`shrink-0 border-t border-line bg-rail flex flex-col transition-all ${
        drawerCollapsed ? "h-[30px]" : "h-[144px]"
      }`}
    >
      <div className="h-[30px] shrink-0 px-3 border-b border-line flex items-center justify-between text-[11px] uppercase tracking-[0.06em] text-muted font-semibold">
        <span className="flex items-center gap-1.5">
          <Terminal className="w-3.5 h-3.5" strokeWidth={1.6} />
          Runtime Output / DXCore &amp; IPC Telemetry
        </span>
        <button
          onClick={toggleDrawer}
          className="px-2 py-0.5 rounded bg-raised text-muted hover:text-fg text-[11px] normal-case tracking-normal flex items-center gap-1 cursor-pointer"
        >
          {drawerCollapsed ? (
            <>
              Expand <ChevronUp className="w-3 h-3" strokeWidth={1.6} />
            </>
          ) : (
            <>
              Collapse <ChevronDown className="w-3 h-3" strokeWidth={1.6} />
            </>
          )}
        </button>
      </div>

      {!drawerCollapsed && (
        <div className="flex-1 overflow-y-auto px-3 py-2 font-mono-tabular text-[11.5px] leading-[1.6] text-muted">
          {logs.map((line) => (
            <div key={line.id}>
              <span className="text-faint">[{line.ts}]</span>{" "}
              <span className="text-npu">[{line.source}]</span> {line.message}
            </div>
          ))}
          <div ref={endRef} />
        </div>
      )}
    </section>
  );
}
