import { engineLabel, type EngineLabel } from "../../lib/engineLabel";
import { useStudioStore } from "../../stores/useStudioStore";

export function EngineChip({ engine }: { engine: EngineLabel }) {
  return (
    <span title={engine.about} className="shrink-0 text-[12px] font-normal px-1.5 rounded border border-line text-muted">
      {engine.name}
    </span>
  );
}

/** What the engine names on the model cards mean, once for all cards. */
export function EngineLegend({ snapdragon, className }: { snapdragon: boolean; className: string }) {
  const language = useStudioStore((s) => s.language);
  return (
    <dl className={`space-y-1.5 ${className}`}>
      {[true, false].map((aihub) => {
        const engine = engineLabel(aihub, snapdragon, language);
        return (
          <div key={engine.name} className="flex flex-wrap items-baseline gap-x-2">
            <dt>
              <EngineChip engine={engine} />
            </dt>
            <dd className="text-muted break-keep">{engine.about}</dd>
          </div>
        );
      })}
    </dl>
  );
}
