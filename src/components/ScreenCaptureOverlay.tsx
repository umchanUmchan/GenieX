import { Check, Crop, X } from "lucide-react";
import { useRef, useState } from "react";
import { cropDataUrl, selectionToSource, type Rect } from "../lib/image";
import { useStudioStore } from "../stores/useStudioStore";
import type { Screenshot } from "../types/studio";

interface Props {
  shot: Screenshot;
  onCancel: () => void;
  onPick: (dataUrl: string, label: string) => void;
}

/** Full-window overlay: drag a region of the captured screen, or take the whole screen. */
export function ScreenCaptureOverlay({ shot, onCancel, onPick }: Props) {
  const ko = useStudioStore((s) => s.uiMode === "beginner" && s.language === "ko");
  const simple = useStudioStore((s) => s.uiMode === "beginner");
  const imgRef = useRef<HTMLImageElement>(null);
  const [sel, setSel] = useState<Rect | null>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);

  function local(e: React.PointerEvent) {
    const r = imgRef.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
      y: Math.max(0, Math.min(r.height, e.clientY - r.top)),
    };
  }

  function source(): Rect | null {
    const img = imgRef.current;
    if (!img || !sel) return null;
    return selectionToSource(
      sel,
      { w: img.clientWidth, h: img.clientHeight },
      { w: img.naturalWidth, h: img.naturalHeight },
    );
  }

  async function confirm(whole: boolean) {
    const rect = whole ? null : source();
    if (!whole && !rect) return;
    setBusy(true);
    try {
      const dataUrl = await cropDataUrl(shot.dataUrl, rect, 1536);
      onPick(dataUrl, rect ? `screen ${rect.w}x${rect.h}` : `screen ${shot.width}x${shot.height}`);
    } finally {
      setBusy(false);
    }
  }

  const valid = source() !== null;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex flex-col" role="dialog" aria-label={ko ? "화면 찍기" : "Screen capture"}>
      <div className="min-h-10 px-4 py-1.5 gap-2 flex flex-wrap items-center justify-between border-b border-[#232734] bg-[#0C0D10] text-[12px]">
        <span className="flex items-center gap-2 font-semibold text-[#E5E7EB]">
          <Crop className="w-3.5 h-3.5" strokeWidth={1.6} />
          {ko ? "첨부할 부분을 마우스로 끌어 고르세요" : "Drag to select a region"}
          {!simple && (
            <span className="font-normal text-[#8B92A5] font-mono-tabular">
              {shot.width}x{shot.height}, resized to at most 1536 px on attach
            </span>
          )}
        </span>
        <div className="flex items-center gap-2">
          <button
            disabled={busy}
            onClick={() => void confirm(true)}
            className="px-2.5 py-1 rounded-[4px] border border-[#232734] bg-[#181B23] hover:bg-[#232734] text-[#E5E7EB] cursor-pointer disabled:opacity-45"
          >
            {ko ? "전체 화면 첨부" : "Use whole screen"}
          </button>
          <button
            disabled={busy || !valid}
            onClick={() => void confirm(false)}
            className="px-2.5 py-1 rounded-[4px] bg-[#E31837] hover:bg-[#c91530] text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            <Check className="w-3.5 h-3.5" strokeWidth={1.8} />
            {ko ? "고른 부분 첨부" : "Attach region"}
          </button>
          <button
            onClick={onCancel}
            aria-label={ko ? "취소" : "Cancel capture"}
            className="text-[#8B92A5] hover:text-[#E5E7EB] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center p-4">
        <div
          className="relative inline-block cursor-crosshair select-none touch-none"
          onPointerDown={(e) => {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            const p = local(e);
            setAnchor(p);
            setSel({ x: p.x, y: p.y, w: 0, h: 0 });
          }}
          onPointerMove={(e) => {
            if (!anchor) return;
            const p = local(e);
            setSel({ x: anchor.x, y: anchor.y, w: p.x - anchor.x, h: p.y - anchor.y });
          }}
          onPointerUp={() => setAnchor(null)}
        >
          <img
            ref={imgRef}
            src={shot.dataUrl}
            alt="Captured screen"
            draggable={false}
            className="max-w-full max-h-[calc(100vh-88px)] block border border-[#343A4D]"
          />
          {sel && (
            <div
              className="absolute border border-[#38BDF8] bg-[#38BDF8]/10 pointer-events-none"
              style={{
                left: Math.min(sel.x, sel.x + sel.w),
                top: Math.min(sel.y, sel.y + sel.h),
                width: Math.abs(sel.w),
                height: Math.abs(sel.h),
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
