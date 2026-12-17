import { LoaderCircle, X } from "lucide-react";
import { useModelStore } from "../../stores/useModelStore";
import { btn } from "./ui";

/** Inline progress of the one active download / pull / import, shown at the top of the store. */
export function TransferBar({ keys }: { keys?: string[] }) {
  const transfer = useModelStore((s) => s.transfer);
  const cancel = useModelStore((s) => s.cancelTransfer);
  if (!transfer || (keys && !keys.includes(transfer.key))) return null;
  return (
    <div className="border border-[#232734] rounded-[6px] bg-[#12141A] p-2.5 text-[12px]">
      <div className="flex items-center gap-2">
        <LoaderCircle size={14} className="animate-spin text-[#38BDF8] shrink-0" />
        <span className="font-semibold text-[#E5E7EB] truncate">{transfer.label}</span>
        <span className="font-mono-tabular text-[11px] text-[#8B92A5] ml-auto shrink-0">
          {transfer.pct !== null ? `${transfer.pct}%` : transfer.stage}
        </span>
        <button className={btn} onClick={() => void cancel()}>
          <X size={12} /> Cancel
        </button>
      </div>
      <div className="mt-2 h-[3px] bg-[#232734] rounded-full overflow-hidden">
        {transfer.pct !== null ? (
          <div className="h-full bg-[#38BDF8] transition-[width] duration-200" style={{ width: `${transfer.pct}%` }} />
        ) : (
          <div className="h-full w-1/3 bg-[#38BDF8]/70 animate-pulse" />
        )}
      </div>
      <p className="mt-1.5 font-mono-tabular text-[11px] text-[#8B92A5] truncate">{transfer.message}</p>
    </div>
  );
}
