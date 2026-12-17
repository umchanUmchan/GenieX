import { sparkPoints } from "../lib/telemetry";

/** Tiny dependency-free line chart. `ceiling` fixes the top of the scale (e.g. 100 for percent). */
export function Sparkline({
  values,
  color = "#38BDF8",
  width = 72,
  height = 22,
  ceiling,
  label,
}: {
  values: (number | null)[];
  color?: string;
  width?: number;
  height?: number;
  ceiling?: number;
  label?: string;
}) {
  const pts = sparkPoints(values, width, height, ceiling);
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label ?? "trend"}
      className="shrink-0 rounded-[3px] bg-[#0C0D10] border border-[#232734]"
    >
      {pts ? (
        <polyline points={pts} fill="none" stroke={color} strokeWidth={1.2} strokeLinejoin="round" />
      ) : (
        <line x1={1} y1={height - 1} x2={width - 1} y2={height - 1} stroke="#232734" strokeWidth={1} />
      )}
    </svg>
  );
}
