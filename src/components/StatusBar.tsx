import { useStudioStore } from "../stores/useStudioStore";

export function StatusBar() {
  const { target, lastTtftMs, lastDecodeTps, hardware, backendMode } = useStudioStore();
  const tag = backendMode === "mock" ? " [MOCK]" : "";

  const endpointText =
    target === "wos"
      ? `Target: WoS Local · GenieX serve (127.0.0.1:18181)${tag}`
      : target === "remote"
        ? `Target: Remote GenieX (PIN / Bearer)${tag}`
        : `Target: x64 Compat Engine (AppData llama-server)${tag}`;

  return (
    <footer className="h-6 shrink-0 bg-[#090A0D] border-t border-[#232734] px-3 flex items-center justify-between text-[11px] font-mono-tabular text-[#8B92A5] select-none">
      <span className="truncate">{endpointText}</span>
      <span className="shrink-0">
        TTFT {lastTtftMs}ms | Decode {lastDecodeTps} tok/s | RAM{" "}
        {hardware ? `${hardware.usedRamGb}/${hardware.totalRamGb} GB` : "..."}
      </span>
    </footer>
  );
}
