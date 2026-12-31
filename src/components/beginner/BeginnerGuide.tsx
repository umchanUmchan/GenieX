import { Check, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { useStudioStore } from "../../stores/useStudioStore";
import { bigPlain, bigPrimary, card, InstallButton } from "./ui";
import { NpuCompare } from "./NpuCompare";
import { useBeginnerText } from "./useBeginnerText";
import { useSetupStage } from "./useSetupStage";

function Step({ n, title, state, children }: { n: number; title: string; state: "done" | "now" | "later"; children?: ReactNode }) {
  const t = useBeginnerText();
  return (
    <li className={`${card} flex gap-3 ${state === "later" ? "opacity-55" : ""}`}>
      <span
        className={`w-6 h-6 shrink-0 rounded-full grid place-items-center text-[13px] font-semibold ${
          state === "done" ? "bg-ok/15 text-ok" : state === "now" ? "bg-brand text-white" : "bg-line text-muted"
        }`}
      >
        {state === "done" ? <Check aria-label={t.done} className="w-3.5 h-3.5" strokeWidth={2} /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="text-[14.5px] font-semibold leading-6">{title}</div>
        {state === "now" && children}
      </div>
    </li>
  );
}

/** Empty chat of the beginner screen: what is left to set up, or a few prompts to start from. */
export function BeginnerGuide({ onExample }: { onExample: (text: string) => void }) {
  const t = useBeginnerText();
  const stage = useSetupStage();
  const { target, setActiveTab, refreshHardware, refreshRuntime, refreshCatalog } = useStudioStore();

  if (stage === "checking") {
    return (
      <div className="h-full grid place-items-center text-[14px] text-muted" role="status">
        <span className="flex items-center gap-2">
          <LoaderCircle className="w-4 h-4 animate-spin" strokeWidth={1.6} />
          {t.checking}
        </span>
      </div>
    );
  }

  if (stage === "ready") {
    return (
      <div className="min-h-full grid place-items-center">
        <div className="w-full max-w-[560px] space-y-4 text-center">
          <h1 className="text-[20px] font-semibold">{t.welcome}</h1>
          <p className="text-[14px] text-muted">{t.welcomeNote}</p>
          <div className="space-y-2">
            {t.examples.map((text) => (
              <button key={text} onClick={() => onExample(text)} className={`${bigPlain} w-full !justify-start text-left`}>
                {text}
              </button>
            ))}
          </div>
          <NpuCompare />
        </div>
      </div>
    );
  }

  const recheck = async () => {
    await refreshHardware();
    await refreshRuntime();
    await refreshCatalog();
  };

  return (
    <div className="min-h-full grid place-items-center">
      <div className="w-full max-w-[560px] space-y-4">
        <div className="space-y-1">
          <h1 className="text-[20px] font-semibold">{t.setupTitle}</h1>
          <p className="text-[14px] text-muted">{t.setupNote}</p>
        </div>
        <ol className="list-none p-0 space-y-2.5">
          <Step n={1} title={t.stepEngine} state={stage === "engine" ? "now" : "done"}>
            {target === "wos" ? (
              <>
                <p className="text-[13.5px] text-muted">{t.engineGeniex}</p>
                <button className={bigPrimary} onClick={() => void recheck()}>
                  {t.engineRecheck}
                </button>
              </>
            ) : (
              <>
                <p className="text-[13.5px] text-muted">{t.engineX64}</p>
                <InstallButton kind="engine" label={t.download} />
              </>
            )}
          </Step>
          <Step n={2} title={t.stepModel} state={stage === "model" ? "now" : "later"}>
            <p className="text-[13.5px] text-muted">{t.modelNote}</p>
            <button className={bigPrimary} onClick={() => setActiveTab("models")}>
              {t.chooseModel}
            </button>
          </Step>
          <Step n={3} title={t.stepChat} state="later" />
        </ol>
      </div>
    </div>
  );
}
