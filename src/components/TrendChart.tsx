import { useState } from "react";
import { trendLines } from "../lib/telemetry";

const W = 320;
const H = 64;

function time(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

/** One measure over time. Hover or arrow keys show the value at a moment; gaps were not measured. */
export function TrendChart({
  title,
  now,
  note,
  points,
  ceiling,
  format,
  dots,
}: {
  title: string;
  now: string;
  note?: string;
  points: { t: number; v: number | null }[];
  /** Top of the scale; the highest value when it is not known. */
  ceiling?: number;
  format: (v: number) => string;
  /** For separate events, such as replies: a dot each, drawn over this span of time. */
  dots?: { from: number; to: number };
}) {
  const [at, setAt] = useState<number | null>(null);
  const values = points.flatMap((p) => (p.v === null ? [] : [p.v]));
  const top = Math.max(ceiling ?? 0, ...(ceiling ? [] : values.map((v) => v * 1.15)), 1e-9);
  const start = dots?.from ?? points[0]?.t ?? 0;
  const span = Math.max((dots?.to ?? points[points.length - 1]?.t ?? 0) - start, 1);
  const lines = dots
    ? points.flatMap((p) => (p.v === null ? [] : [[{ x: (p.t - start) / span, y: 1 - p.v / top }]]))
    : trendLines(points, top);
  const hover = at === null ? null : points[Math.min(at, points.length - 1)] ?? null;

  function nearest(fraction: number): number {
    const t = start + fraction * span;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.t - t) < Math.abs(points[best].t - t)) best = i;
    });
    return best;
  }

  return (
    <figure className="m-0 rounded-[6px] border border-line bg-pane p-3 space-y-1.5 min-w-0">
      <figcaption className="flex justify-between gap-2 text-[11.5px]">
        <span className="text-fg font-semibold truncate" title={title}>{title}</span>
        <span className="font-mono-tabular text-fg shrink-0">
          {hover ? `${time(hover.t)} · ${hover.v === null ? "n/a" : format(hover.v)}` : now}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height={H}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${title}, now ${now}`}
        tabIndex={values.length > 0 ? 0 : -1}
        className={`block rounded-[3px] bg-canvas border border-line ${dots ? "overflow-visible" : ""}`}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (points.length > 0) setAt(nearest((e.clientX - box.left) / box.width));
        }}
        onMouseLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
          if (!step || points.length === 0) return;
          e.preventDefault();
          setAt(Math.min(points.length - 1, Math.max(0, (at ?? points.length - 1) + step)));
        }}
      >
        <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="var(--border-subtle)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        {lines.map((l, i) => (
          <polyline
            key={i}
            // A single reading between two gaps would be invisible as a line of one point.
            points={(l.length === 1 ? [l[0], { x: l[0].x + (dots ? 0 : 0.004), y: l[0].y }] : l)
              .map((p) => `${(p.x * W).toFixed(1)},${(2 + p.y * (H - 4)).toFixed(1)}`)
              .join(" ")}
            fill="none"
            stroke="var(--accent-npu)"
            strokeWidth={dots ? 8 : 2}
            strokeLinecap={dots ? "round" : undefined}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {hover && (
          <line
            x1={((hover.t - start) / span) * W}
            x2={((hover.t - start) / span) * W}
            y1={0}
            y2={H}
            stroke="var(--fg-muted)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <div className="flex justify-between gap-2 text-[10.5px] text-muted font-mono-tabular">
        <span>{points.length > 0 ? time(start) : ""}</span>
        <span className="truncate" title={note}>{values.length === 0 ? (note ?? "not measured") : `${note ? `${note} · ` : ""}top ${format(top)}`}</span>
      </div>
    </figure>
  );
}
