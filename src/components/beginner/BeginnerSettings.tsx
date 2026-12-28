import { ScrollText } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ttsAvailable } from "../../lib/tts";
import { updateErrorKo } from "../../lib/beginner";
import { useStudioStore } from "../../stores/useStudioStore";
import { useUpdateStore } from "../../stores/useUpdateStore";
import type { PowerMode } from "../../types/studio";
import { LicensesModal } from "../LicensesModal";
import { bigPlain, bigPrimary, card, InstallButton, Progress } from "./ui";

function Row({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <div className={`${card} flex flex-wrap items-center gap-x-4 gap-y-3`}>
      <div className="flex-1 basis-[240px] min-w-0">
        <div className="text-[14.5px] font-semibold">{title}</div>
        <div className="text-[13px] text-[#8B92A5]">{note}</div>
      </div>
      {children}
    </div>
  );
}

function Choice<T>({ label, value, options, onPick }: { label: string; value: T; options: { v: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-[6px] border border-[#343A4D] overflow-hidden">
      {options.map((o) => (
        <button
          key={o.label}
          aria-pressed={value === o.v}
          onClick={() => onPick(o.v)}
          className={`min-h-9 px-3 text-[13.5px] whitespace-nowrap cursor-pointer border-l first:border-l-0 border-[#343A4D] ${
            value === o.v ? "bg-[#E31837] text-white font-semibold" : "bg-[#181B23] text-[#8B92A5] hover:text-[#E5E7EB]"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const ON_OFF = [
  { v: false, label: "끄기" },
  { v: true, label: "켜기" },
];
const STYLES = [
  { v: 0.2, label: "정확하게" },
  { v: 0.6, label: "보통" },
  { v: 0.9, label: "창의적으로" },
];
const POWER: { v: PowerMode; label: string }[] = [
  { v: "efficiency", label: "절전" },
  { v: "balanced", label: "보통" },
  { v: "burst", label: "빠르게" },
];

function UpdateRow() {
  const auto = useStudioStore((s) => s.autoUpdateCheck);
  const setAuto = useStudioStore((s) => s.setAutoUpdateCheck);
  const streaming = useStudioStore((s) => s.isStreaming);
  const { current, phase, available, upToDate, stage, pct, error, check, install } = useUpdateStore();
  const state =
    phase === "checking"
      ? "새 버전이 있는지 확인하고 있습니다."
      : available
        ? `새 버전 ${available.version}이 나왔습니다. 설치하는 동안 앱이 닫혔다가 다시 열립니다.`
        : upToDate
          ? "최신 버전을 쓰고 있습니다."
          : "새 버전이 있는지 확인할 수 있습니다.";
  return (
    <>
      <Row title={`앱 업데이트${current ? ` (지금 버전 ${current})` : ""}`} note={error ? updateErrorKo(error) : state}>
        {phase === "installing" ? (
          <div className="w-[200px]">
            <Progress stage={stage} pct={pct} />
          </div>
        ) : available ? (
          <button className={bigPrimary} disabled={streaming || phase !== "idle"} onClick={() => void install()}>
            지금 설치
          </button>
        ) : (
          <button className={bigPlain} disabled={phase !== "idle"} onClick={() => void check()}>
            업데이트 확인
          </button>
        )}
      </Row>
      <Row title="새 버전 알림" note="앱을 켤 때 GitHub에서 새 버전이 있는지만 확인합니다. 설치는 버튼을 눌러야 시작됩니다.">
        <Choice label="새 버전 알림" value={auto} options={ON_OFF} onPick={setAuto} />
      </Row>
    </>
  );
}

export function BeginnerSettings() {
  const { ttsEnabled, setTtsEnabled, enableThink, setEnableThink, temperature, setTemperature, powerMode, setPowerMode, stt } =
    useStudioStore();
  const [licenses, setLicenses] = useState(false);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5">
      <div className="max-w-[720px] mx-auto space-y-2.5">
        <h2 className="mb-3 text-[16px] font-semibold">설정</h2>
        <Row
          title="말로 입력하기"
          note={
            stt?.ready
              ? "준비됐습니다. 대화 화면에서 '말하기'를 누르세요."
              : "음성을 글로 바꾸는 프로그램을 설치합니다. 내려받는 크기는 150MB 정도이며, 음성은 이 PC 안에서 처리됩니다."
          }
        >
          {!stt?.ready && <InstallButton kind="voice" label="설치하기" />}
        </Row>
        <Row title="답변 읽어 주기" note={ttsAvailable() ? "답변이 끝나면 Windows 음성으로 읽어 줍니다." : "이 PC에서는 사용할 수 없습니다."}>
          {ttsAvailable() && <Choice label="답변 읽어 주기" value={ttsEnabled} options={ON_OFF} onPick={setTtsEnabled} />}
        </Row>
        <Row title="깊게 생각하기" note="답하기 전에 생각하는 과정을 거칩니다. 더 오래 걸리며, 지원하는 모델에서만 작동합니다.">
          <Choice label="깊게 생각하기" value={enableThink} options={ON_OFF} onPick={setEnableThink} />
        </Row>
        <Row title="답변 방식" note="창의적일수록 같은 질문에도 답이 다양해집니다.">
          <Choice label="답변 방식" value={temperature} options={STYLES} onPick={setTemperature} />
        </Row>
        <Row title="속도와 전력" note="빠르게 할수록 배터리를 더 씁니다.">
          <Choice label="속도와 전력" value={powerMode} options={POWER} onPick={setPowerMode} />
        </Row>
        <UpdateRow />
        <div className="pt-2">
          <button className={bigPlain} onClick={() => setLicenses(true)}>
            <ScrollText className="w-4 h-4" strokeWidth={1.6} />
            라이선스 정보 (영어)
          </button>
        </div>
      </div>
      {licenses && <LicensesModal onClose={() => setLicenses(false)} />}
    </div>
  );
}
