import { Shield } from "lucide-react";
import { useState } from "react";
import { useStudioStore } from "../stores/useStudioStore";

export function CloudByomView() {
  const { appendLog } = useStudioStore();
  const [token, setToken] = useState("qai_demo_token_saved_in_keyring");

  function syncJobs() {
    appendLog("qai_hub", "Sync requested via lightweight qai-hub venv client (Phase 5 integration)");
  }

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-[#E5E7EB] m-0">
            Qualcomm AI Hub Cloud Bridge (BYOM)
          </h2>
          <p className="text-[12px] text-[#8B92A5] m-0 mt-0.5 flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-[#34D399]" strokeWidth={1.6} />
            API Token은 Windows Credential Manager에 저장되며 격리된 Python venv의 경량 qai-hub 클라이언트로 연동됩니다.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="bg-[#12141A] border border-[#232734] rounded-[4px] px-2.5 py-1 text-[12px] font-mono-tabular outline-none"
          />
          <button
            onClick={syncJobs}
            className="px-3 py-1 rounded-[4px] bg-[#E31837] text-white text-[12px] font-semibold cursor-pointer"
          >
            Sync Jobs
          </button>
        </div>
      </div>

      <div className="border border-[#232734] rounded-[6px] overflow-hidden bg-[#12141A]">
        <table className="w-full border-collapse text-[12px] font-mono-tabular">
          <thead>
            <tr className="bg-[#181B23] text-[#8B92A5] border-b border-[#232734] text-left">
              <th className="py-2 px-3">Job ID</th>
              <th className="py-2 px-3">Model</th>
              <th className="py-2 px-3">Target Device</th>
              <th className="py-2 px-3">Runtime</th>
              <th className="py-2 px-3">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-[#232734]">
              <td className="py-2.5 px-3">jg9x4m2kp</td>
              <td className="py-2.5 px-3 font-sans">Qwen3-4B-Instruct</td>
              <td className="py-2.5 px-3 font-sans">Snapdragon X Elite CRD</td>
              <td className="py-2.5 px-3">genie (w4a16)</td>
              <td className="py-2.5 px-3 text-[#34D399]">SUCCESS</td>
            </tr>
            <tr>
              <td className="py-2.5 px-3">jpe81k9vz</td>
              <td className="py-2.5 px-3 font-sans">whisper_large_v3_turbo</td>
              <td className="py-2.5 px-3 font-sans">Snapdragon X Elite CRD</td>
              <td className="py-2.5 px-3">precompiled_qnn_onnx</td>
              <td className="py-2.5 px-3 text-[#34D399]">SUCCESS</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
