import { Check, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { useStudioStore } from "../../stores/useStudioStore";
import { bigPlain, bigPrimary, card, InstallButton } from "./ui";
import { useSetupStage } from "./useSetupStage";

const EXAMPLES = ["회의 일정을 바꾸자는 이메일을 정중하게 써 줘", "주말에 할 만한 실내 취미를 세 가지 추천해 줘", "블랙홀을 초등학생도 알 수 있게 설명해 줘"];

function Step({ n, title, state, children }: { n: number; title: string; state: "done" | "now" | "later"; children?: ReactNode }) {
  return (
    <li className={`${card} flex gap-3 ${state === "later" ? "opacity-55" : ""}`}>
      <span
        className={`w-6 h-6 shrink-0 rounded-full grid place-items-center text-[13px] font-semibold ${
          state === "done" ? "bg-[#34D399]/15 text-[#34D399]" : state === "now" ? "bg-[#E31837] text-white" : "bg-[#232734] text-[#8B92A5]"
        }`}
      >
        {state === "done" ? <Check aria-label="완료" className="w-3.5 h-3.5" strokeWidth={2} /> : n}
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
  const stage = useSetupStage();
  const { target, setActiveTab, refreshHardware, refreshRuntime, refreshCatalog } = useStudioStore();

  if (stage === "checking") {
    return (
      <div className="h-full grid place-items-center text-[14px] text-[#8B92A5]" role="status">
        <span className="flex items-center gap-2">
          <LoaderCircle className="w-4 h-4 animate-spin" strokeWidth={1.6} />이 PC의 준비 상태를 확인하는 중입니다
        </span>
      </div>
    );
  }

  if (stage === "ready") {
    return (
      <div className="min-h-full grid place-items-center">
        <div className="w-full max-w-[560px] space-y-4 text-center">
          <h1 className="text-[20px] font-semibold">무엇을 도와드릴까요?</h1>
          <p className="text-[14px] text-[#8B92A5]">AI가 이 PC 안에서 실행됩니다. 아래 예시를 눌러 시작해 보세요.</p>
          <div className="space-y-2">
            {EXAMPLES.map((t) => (
              <button key={t} onClick={() => onExample(t)} className={`${bigPlain} w-full !justify-start text-left`}>
                {t}
              </button>
            ))}
          </div>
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
          <h1 className="text-[20px] font-semibold">처음 한 번만 준비하면 됩니다</h1>
          <p className="text-[14px] text-[#8B92A5]">준비가 끝나면 AI가 이 PC 안에서 실행됩니다.</p>
        </div>
        <ol className="list-none p-0 space-y-2.5">
          <Step n={1} title="AI 실행 프로그램 준비" state={stage === "engine" ? "now" : "done"}>
            {target === "wos" ? (
              <>
                <p className="text-[13.5px] text-[#8B92A5]">
                  Qualcomm GenieX CLI가 이 PC에 없습니다. 이 앱에 포함할 수 없는 프로그램이라 직접 설치해야 합니다. 설치한 뒤 아래 버튼을 눌러 주세요.
                </p>
                <button className={bigPrimary} onClick={() => void recheck()}>
                  설치했어요, 다시 확인
                </button>
              </>
            ) : (
              <>
                <p className="text-[13.5px] text-[#8B92A5]">모델을 실행할 때 쓰는 프로그램(llama.cpp)을 내려받습니다.</p>
                <InstallButton kind="engine" label="내려받기" />
              </>
            )}
          </Step>
          <Step n={2} title="AI 모델 받기" state={stage === "model" ? "now" : "later"}>
            <p className="text-[13.5px] text-[#8B92A5]">
              모델은 답변을 만드는 두뇌입니다. 크기가 수백 MB에서 몇 GB이므로 Wi-Fi에서 받는 것이 좋습니다.
            </p>
            <button className={bigPrimary} onClick={() => setActiveTab("models")}>
              모델 고르기
            </button>
          </Step>
          <Step n={3} title="대화 시작" state="later" />
        </ol>
      </div>
    </div>
  );
}
