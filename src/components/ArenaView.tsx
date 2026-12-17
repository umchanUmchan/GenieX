import { Play } from "lucide-react";
import { useState } from "react";
import { useStudioStore } from "../stores/useStudioStore";

export function ArenaView() {
  const { appendLog } = useStudioStore();
  const [scenario, setScenario] = useState<"same" | "cross">("same");
  const [status, setStatus] = useState("Ready (M0 Simulation)");

  function runMockBench() {
    setStatus("Running Sequential Sweep...");
    appendLog("arena", `Started A/B benchmark scenario=${scenario}`);
    setTimeout(() => {
      setStatus("Completed · Saved to rusqlite (M1)");
      appendLog("arena", "A/B sweep done: QAIRT NPU 47.4 tok/s vs Baseline 17.7 tok/s (2.68x)");
    }, 500);
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#E5E7EB] m-0">
            A/B Benchmark Arena &amp; GenieX Bench
          </h2>
          <p className="text-[12px] text-[#8B92A5] m-0 mt-0.5">
            {scenario === "same"
              ? "동일 기기 비교는 메모리·열 경합 방지를 위해 순차(Sequential)로 실행됩니다."
              : "서로 다른 두 기기(Remote WoS vs Local x64)는 동시(Parallel) 실행이 허용됩니다."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={scenario}
            onChange={(e) => setScenario(e.target.value as "same" | "cross")}
            className="bg-[#12141A] border border-[#232734] rounded-[4px] px-2.5 py-1 text-[12px]"
          >
            <option value="same">Same Device · Sequential (NPU vs CPU)</option>
            <option value="cross">Cross Device · Parallel (Remote NPU vs x64)</option>
          </select>
          <button
            onClick={runMockBench}
            className="px-3 py-1 rounded-[4px] bg-[#E31837] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" strokeWidth={1.6} />
            Run Suite
          </button>
        </div>
      </div>

      <div className="font-mono-tabular text-[11.5px] px-3 py-2 rounded-[5px] bg-[#12141A] border border-[#232734] flex justify-between">
        <span className="text-[#8B92A5]">Status: {status}</span>
        <span className="text-[#34D399]">Winner: Hexagon NPU (2.68x Decode)</span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-[6px] border border-[#232734] bg-[#12141A] p-3.5 space-y-2">
          <div className="flex justify-between font-mono-tabular text-[11.5px]">
            <span className="text-[#34D399] font-semibold">LANE A · GENIEX QAIRT NPU</span>
            <span className="text-[#8B92A5]">Target: Hexagon HTP</span>
          </div>
          <div className="font-mono-tabular text-[12.5px] space-y-1">
            <div>TTFT : 118 ms</div>
            <div>Prefill : 312.0 tok/s</div>
            <div>Decode : 47.4 tok/s</div>
          </div>
        </div>

        <div className="rounded-[6px] border border-[#232734] bg-[#12141A] p-3.5 space-y-2">
          <div className="flex justify-between font-mono-tabular text-[11.5px]">
            <span className="text-[#8B92A5] font-semibold">
              {scenario === "same" ? "LANE B · CPU FALLBACK" : "LANE B · x64 COMPAT (VULKAN)"}
            </span>
            <span className="text-[#8B92A5]">Baseline</span>
          </div>
          <div className="font-mono-tabular text-[12.5px] space-y-1 text-[#8B92A5]">
            <div>TTFT : {scenario === "same" ? "410 ms" : "390 ms"}</div>
            <div>Prefill : {scenario === "same" ? "88.0 tok/s" : "104.0 tok/s"}</div>
            <div>Decode : {scenario === "same" ? "17.7 tok/s" : "19.4 tok/s"}</div>
          </div>
        </div>
      </div>

      <div className="rounded-[6px] border border-[#232734] bg-[#12141A] p-3.5 space-y-2 font-mono-tabular text-[12px]">
        <div className="font-semibold text-[#E5E7EB]">
          QNN EP 2.x · EPContext Cache Benchmark (Whisper STT)
        </div>
        <div className="flex justify-between text-[#8B92A5]">
          <span>Cold Compile (Cache Disabled)</span>
          <span>14.80 s</span>
        </div>
        <div className="flex justify-between text-[#34D399]">
          <span>Cached Load (EPContext Embedded)</span>
          <span>0.42 s (35.2x faster)</span>
        </div>
      </div>
    </div>
  );
}
