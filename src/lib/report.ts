// Exports for arena and bench results: CSV, Markdown and JSON. Pure string builders.

import type { ArenaConfig, ArenaOutcome } from "./arena";
import type { BenchCell, Stat } from "../types/studio";

function csvField(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const n2 = (v: number | undefined | null) => (v === undefined || v === null ? "" : Number(v.toFixed(2)));

export function benchToCsv(cells: BenchCell[]): string {
  const head = [
    "cell_id", "tool", "plugin", "device", "model",
    "ttft_ms_median", "ttft_ms_stdev",
    "prefill_tps_median", "prefill_tps_stdev",
    "decode_tps_median", "decode_tps_min", "decode_tps_max", "decode_tps_stdev",
    "n_prompt", "n_gen", "repetitions",
  ];
  const rows = cells.map((c) =>
    [
      c.cellId, c.tool, c.plugin, c.device, c.model,
      n2(c.ttftMs?.median), n2(c.ttftMs?.stdev),
      n2(c.prefillTps?.median), n2(c.prefillTps?.stdev),
      n2(c.decodeTps?.median), n2(c.decodeTps?.min), n2(c.decodeTps?.max), n2(c.decodeTps?.stdev),
      c.nPrompt, c.nGen, c.repetitions,
    ]
      .map(csvField)
      .join(","),
  );
  return [head.join(","), ...rows].join("\n") + "\n";
}

const cell = (s: Stat | null, digits = 1) =>
  s ? `${s.median.toFixed(digits)}${s.stdev > 0 ? ` ± ${s.stdev.toFixed(digits)}` : ""}` : "-";

export function benchToMarkdown(cells: BenchCell[], title = "GenieX Studio benchmark"): string {
  const lines = [
    `# ${title}`,
    "",
    "| Cell | Tool | Plugin | Device | Model | TTFT (ms) | Prefill (tok/s) | Decode (tok/s) |",
    "| --- | --- | --- | --- | --- | ---: | ---: | ---: |",
    ...cells.map(
      (c) =>
        `| ${c.cellId} | ${c.tool} | ${c.plugin} | ${c.device} | ${c.model.replace(/\|/g, "\\|")} | ${cell(c.ttftMs, 0)} | ${cell(c.prefillTps)} | ${cell(c.decodeTps)} |`,
    ),
    "",
    "Values are medians ± standard deviation across repetitions.",
    "",
  ];
  return lines.join("\n");
}

export function benchToJson(cells: BenchCell[]): string {
  return JSON.stringify({ generatedBy: "GenieX Studio", cells }, null, 2) + "\n";
}

export function arenaToMarkdown(cfg: ArenaConfig, out: ArenaOutcome): string {
  const row = (id: "A" | "B") => {
    const lane = cfg.lanes[id === "A" ? 0 : 1];
    const s = out.stats[id];
    const f = (m: { median: number; stdev: number } | null, d = 1) =>
      m ? `${m.median.toFixed(d)}${m.stdev > 0 ? ` ± ${m.stdev.toFixed(d)}` : ""}` : "-";
    return `| ${id} | ${lane.label} | ${lane.target} | ${f(s.ttftMs, 0)} | ${f(s.prefillTps)} | ${f(s.decodeTps)} | ${s.runs}${s.failures ? ` (${s.failures} failed)` : ""} |`;
  };
  return [
    "# GenieX Studio A/B arena",
    "",
    `Mode: ${out.mode}. Warm-up ${cfg.warmup}, measured runs ${cfg.runs}, max ${cfg.maxTokens} tokens.`,
    "",
    "| Lane | Model | Target | TTFT (ms) | Prefill (tok/s) | Decode (tok/s) | Runs |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: |",
    row("A"),
    row("B"),
    "",
    `Verdict: ${out.verdict.reason}.`,
    "",
  ].join("\n");
}

/** `bench-2026-12-18-0312.csv` style names, safe for the Windows file dialog. */
export function reportFileName(kind: string, ext: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${kind}-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.${ext}`;
}

// ---- bar chart geometry ----------------------------------------------------------

export interface Bar {
  label: string;
  value: number;
  /** ± standard deviation drawn as a whisker. */
  err: number;
  /** 0..1 of the chart width. */
  frac: number;
  errFrac: number;
}

/** Bars scaled to the largest (value + err) so whiskers never leave the chart. */
export function barLayout(items: { label: string; value: number | null; err?: number }[]): Bar[] {
  const usable = items.filter((i): i is { label: string; value: number; err?: number } => i.value !== null && Number.isFinite(i.value));
  const top = Math.max(...usable.map((i) => i.value + (i.err ?? 0)), 1e-9);
  return usable.map((i) => ({
    label: i.label,
    value: i.value,
    err: i.err ?? 0,
    frac: i.value / top,
    errFrac: (i.err ?? 0) / top,
  }));
}
