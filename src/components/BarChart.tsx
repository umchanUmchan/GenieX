import { barLayout } from "../lib/report";

/** Horizontal bar chart with ± stdev whiskers; pure SVG so it also exports cleanly. */
export function BarChart({
  title,
  unit,
  items,
  color = "var(--accent-npu)",
  decimals = 1,
}: {
  title: string;
  unit: string;
  items: { label: string; value: number | null; err?: number }[];
  color?: string;
  decimals?: number;
}) {
  const bars = barLayout(items);
  const rowH = 22;
  const labelW = 150;
  const valueW = 92;
  const W = 420;
  const plotW = W - labelW - valueW;
  const H = Math.max(bars.length, 1) * rowH + 8;
  return (
    <figure className="m-0 rounded-[6px] border border-line bg-pane p-3 space-y-1.5">
      <figcaption className="text-[11.5px] text-muted flex justify-between">
        <span className="text-fg font-semibold">{title}</span>
        <span className="font-mono-tabular">{unit}</span>
      </figcaption>
      {bars.length === 0 ? (
        <div className="text-[11.5px] text-muted font-mono-tabular py-2">No data reported for this metric.</div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={title}>
          {bars.map((b, i) => {
            const y = 4 + i * rowH;
            const w = Math.max(1, b.frac * plotW);
            const cx = labelW + w;
            return (
              <g key={b.label}>
                <text x={0} y={y + 13} fontSize={11} fill="var(--fg-primary)">
                  {b.label.length > 24 ? `${b.label.slice(0, 23)}…` : b.label}
                  <title>{b.label}</title>
                </text>
                <rect x={labelW} y={y + 3} width={w} height={12} rx={2} fill={color} opacity={0.85} />
                {b.err > 0 && (
                  <g stroke="var(--fg-primary)" strokeWidth={1}>
                    <line x1={cx - b.errFrac * plotW} x2={cx + b.errFrac * plotW} y1={y + 9} y2={y + 9} />
                    <line x1={cx - b.errFrac * plotW} x2={cx - b.errFrac * plotW} y1={y + 5} y2={y + 13} />
                    <line x1={cx + b.errFrac * plotW} x2={cx + b.errFrac * plotW} y1={y + 5} y2={y + 13} />
                  </g>
                )}
                <text x={W} y={y + 13} fontSize={11} textAnchor="end" fill="var(--fg-primary)" fontFamily="ui-monospace, Consolas, monospace">
                  {b.value.toFixed(decimals)}
                  {b.err > 0 ? ` ±${b.err.toFixed(decimals)}` : ""}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </figure>
  );
}
