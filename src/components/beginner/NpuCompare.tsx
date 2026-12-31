import { Gauge, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { modelTitle } from "../../lib/beginner";
import type { BeginnerText } from "../../lib/beginnerText";
import { modelToCompare, shortNumber, verdict, type Comparison } from "../../lib/compare";
import { useCompareStore } from "../../stores/useCompareStore";
import { useStudioStore } from "../../stores/useStudioStore";
import { bigPlain, card } from "./ui";
import { useBeginnerText } from "./useBeginnerText";

function headline(c: Comparison, t: BeginnerText["compare"]): string {
  const v = verdict(c);
  const speed = {
    npu: t.npuFaster(shortNumber(v.times)),
    cpu: t.cpuFaster(shortNumber(v.times)),
    same: t.same,
    none: t.unclear,
  }[v.faster ?? "none"];
  if (!v.thriftier) return speed;
  const part = Math.round(100 * v.part);
  const energy = v.thriftier === "cpu" ? t.cpuLess(part) : v.faster === "npu" ? t.npuLess(part) : t.npuLessSlow(part);
  return `${speed} ${energy}`;
}

/** One measure of both sides. The numbers are written out, so the bars carry nothing alone. */
function Pair({ title, npu, cpu, show, t }: { title: string; npu: number; cpu: number; show: (v: number) => string; t: BeginnerText["compare"] }) {
  const most = Math.max(npu, cpu, 1e-6);
  const bar = (name: string, value: number, color: string) => (
    <div className="grid grid-cols-[36px_1fr_64px] items-center gap-2 text-[13px]">
      <span className="text-muted">{name}</span>
      <span className={`h-2.5 rounded-r-[4px] ${color}`} style={{ width: `${Math.max(1, (100 * value) / most)}%` }} />
      <span className="text-right tabular-nums">{show(value)}</span>
    </div>
  );
  return (
    <div className="space-y-1">
      <div className="text-[13px] font-semibold">{title}</div>
      {bar(t.npu, npu, "bg-npu")}
      {bar(t.cpu, cpu, "bg-faint")}
    </div>
  );
}

function Details({ c, t }: { c: Comparison; t: BeginnerText["compare"] }) {
  const { models, language } = useStudioStore();
  const { npu, cpu } = c;
  const seconds = (ms: number) => t.seconds(shortNumber(ms / 1000));
  const date = new Date(c.at).toLocaleDateString(language === "ko" ? "ko-KR" : "en-US", { year: "numeric", month: "long", day: "numeric" });
  return (
    <div className="space-y-3">
      <Pair t={t} title={t.first} npu={npu.firstMs} cpu={cpu.firstMs} show={seconds} />
      <Pair t={t} title={t.total} npu={npu.totalMs} cpu={cpu.totalMs} show={seconds} />
      {npu.cpuPercent !== null && cpu.cpuPercent !== null && (
        <Pair t={t} title={t.cpuUse} npu={npu.cpuPercent} cpu={cpu.cpuPercent} show={(v) => `${Math.round(v)}%`} />
      )}
      {npu.watts !== null && cpu.watts !== null && (
        <Pair t={t} title={t.power} npu={npu.watts} cpu={cpu.watts} show={(v) => `${Math.round(v)}W`} />
      )}
      <p className="text-[13px] text-muted">
        {t.lower} {t.how(modelTitle(models, c.model), date)}
        {(npu.watts === null || cpu.watts === null) && ` ${t.noPower}`}
      </p>
    </div>
  );
}

/** What the NPU of this PC is good for, measured here. Nothing on a PC that has none to use. */
export function NpuCompare() {
  const t = useBeginnerText().compare;
  const { step, seconds, result, error, ended, stuck, run } = useCompareStore();
  const [open, setOpen] = useState(false);
  const model = useStudioStore((s) => (s.backendMode === "live" ? modelToCompare(s) : null));
  const busy = useStudioStore((s) => s.isStreaming);
  const shared = useStudioStore((s) => s.runtime?.remoteHost.active ?? false);
  if (stuck === "now") {
    return (
      <section className={`${card} text-left space-y-1`} aria-label={t.stuckTitle} role="alert">
        <div className="text-[14px] font-semibold text-warn">{t.stuckTitle}</div>
        <p className="text-[13px] text-muted">{t.stuck}</p>
      </section>
    );
  }
  if (!model || shared || stuck) return null;

  const start = () => {
    setOpen(true);
    void run();
  };
  const side = step && t[step.side];

  return (
    <section className={`${card} text-left space-y-3`} aria-label={t.title}>
      <div className="flex gap-2.5">
        <Gauge aria-hidden className="w-4 h-4 mt-0.5 shrink-0 text-npu" strokeWidth={1.6} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[14px] font-semibold">{result && !step ? headline(result, t) : t.title}</div>
          {!result && !step && <p className="text-[13px] text-muted">{t.note}</p>}
          {step && (
            <p className="text-[13px] text-muted flex items-center gap-1.5" role="status">
              <LoaderCircle className="w-3.5 h-3.5 animate-spin shrink-0" strokeWidth={1.6} />
              {step.phase === "back" ? t.back : step.phase === "load" ? t.load(side!) : t.answer(side!, Math.floor(seconds))}
            </p>
          )}
          {step && <p className="text-[13px] text-muted">{t.stopNote}</p>}
          {ended && !step && <p className="text-[13px] text-warn">{t[ended]}</p>}
          {error && !step && <p className="text-[13px] text-warn break-words">{t.failed(error)}</p>}
        </div>
      </div>
      {result && !step && open && <Details c={result} t={t} />}
      {!step && (
        <div className="flex flex-wrap gap-2">
          {result && (
            <button className={bigPlain} aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t.close : t.details}
            </button>
          )}
          {(!result || open) && (
            <button className={bigPlain} disabled={busy} onClick={start}>
              {result ? t.again : t.start}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
