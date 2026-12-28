import { ScrollText } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ttsAvailable } from "../../lib/tts";
import { updateErrorText } from "../../lib/beginner";
import { deviceChoices, deviceInUse } from "../../lib/device";
import { useEngineUpdateStore } from "../../stores/useEngineUpdateStore";
import { useStudioStore } from "../../stores/useStudioStore";
import { useUpdateStore } from "../../stores/useUpdateStore";
import type { ComputeDevice, Language, PowerMode, Theme } from "../../types/studio";
import { LicensesModal } from "../LicensesModal";
import { bigPlain, bigPrimary, card, InstallButton, Progress } from "./ui";
import { useBeginnerText } from "./useBeginnerText";

function Row({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <div className={`${card} flex flex-wrap items-center gap-x-4 gap-y-3`}>
      <div className="flex-1 basis-[240px] min-w-0">
        <div className="text-[14.5px] font-semibold">{title}</div>
        <div className="text-[13px] text-muted">{note}</div>
      </div>
      {children}
    </div>
  );
}

function Choice<T>({ label, value, options, onPick }: { label: string; value: T; options: { v: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-[6px] border border-line-strong overflow-hidden">
      {options.map((o) => (
        <button
          key={o.label}
          aria-pressed={value === o.v}
          onClick={() => onPick(o.v)}
          className={`min-h-9 px-3 text-[13.5px] whitespace-nowrap cursor-pointer border-l first:border-l-0 border-line-strong ${
            value === o.v ? "bg-brand text-white font-semibold" : "bg-raised text-muted hover:text-fg"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Each language in its own words, so it can be found from the other one. */
const LANGUAGES: { v: Language; label: string }[] = [
  { v: "ko", label: "한국어" },
  { v: "en", label: "English" },
];

function useOnOff() {
  const t = useBeginnerText();
  return [
    { v: false, label: t.off },
    { v: true, label: t.on },
  ];
}

function DeviceRow() {
  const t = useBeginnerText();
  const { hardware, target, models, activeModelId, device: saved, setDevice } = useStudioStore();
  const context = { hardware, target, models, modelId: activeModelId };
  const choices = deviceChoices(context);
  if (choices.length < 2) return null;
  const device = deviceInUse(saved, context);
  return (
    <Row title={t.device} note={t.deviceNotes[device]}>
      <Choice<ComputeDevice>
        label={t.device}
        value={device}
        options={choices.map((v) => ({ v, label: t.devices[v] }))}
        onPick={setDevice}
      />
    </Row>
  );
}

function UpdateRow() {
  const t = useBeginnerText();
  const onOff = useOnOff();
  const auto = useStudioStore((s) => s.autoUpdateCheck);
  const setAuto = useStudioStore((s) => s.setAutoUpdateCheck);
  const streaming = useStudioStore((s) => s.isStreaming);
  const { current, phase, available, upToDate, stage, pct, error, check, install } = useUpdateStore();
  const engine = useEngineUpdateStore();
  const busy = phase !== "idle" || engine.phase !== "idle";
  const state =
    phase === "checking"
      ? t.updateChecking
      : available
        ? `${t.updateFound(available.version)} ${t.updateRestart}`
        : upToDate
          ? t.updateLatest
          : t.updateIdle;
  return (
    <>
      <Row title={`${t.update}${current ? t.updateVersion(current) : ""}`} note={error ? updateErrorText(error, t) : state}>
        {phase === "installing" ? (
          <div className="w-[200px]">
            <Progress stage={stage} pct={pct} />
          </div>
        ) : available ? (
          <button className={bigPrimary} disabled={streaming || busy} onClick={() => void install()}>
            {t.installNow}
          </button>
        ) : (
          <button className={bigPlain} disabled={busy} onClick={() => void Promise.all([check(), engine.check()])}>
            {t.updateCheck}
          </button>
        )}
      </Row>
      {engine.geniex && (
        <Row
          title={`${t.engine}${engine.geniex.current ? t.updateVersion(engine.geniex.current) : ""}`}
          note={
            engine.error
              ? updateErrorText(engine.error, t)
              : engine.geniex.newer
                ? `${t.updateFound(engine.geniex.latest!)} ${t.engineNote}`
                : engine.geniex.latest
                  ? t.updateLatest
                  : t.updateIdle
          }
        >
          {engine.phase === "installing" ? (
            <div className="w-[200px]">
              <Progress stage={engine.stage} pct={null} />
            </div>
          ) : (
            engine.geniex.newer && (
              <button className={bigPrimary} disabled={streaming || busy} onClick={() => void engine.updateGeniex()}>
                {t.updateNow}
              </button>
            )
          )}
        </Row>
      )}
      <Row title={t.updateNotify} note={t.updateNotifyNote}>
        <Choice label={t.updateNotify} value={auto} options={onOff} onPick={setAuto} />
      </Row>
    </>
  );
}

export function BeginnerSettings() {
  const { ttsEnabled, setTtsEnabled, enableThink, setEnableThink, temperature, setTemperature, powerMode, setPowerMode, stt, language, setLanguage, theme, setTheme } =
    useStudioStore();
  const t = useBeginnerText();
  const onOff = useOnOff();
  const [licenses, setLicenses] = useState(false);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5">
      <div className="max-w-[720px] mx-auto space-y-2.5">
        <h2 className="mb-3 text-[16px] font-semibold">{t.settings}</h2>
        <Row title={t.language} note={t.languageNote}>
          <Choice label={t.language} value={language} options={LANGUAGES} onPick={setLanguage} />
        </Row>
        <Row title={t.theme} note={t.themeNote}>
          <Choice<Theme>
            label={t.theme}
            value={theme}
            options={[
              { v: "light", label: t.themes.light },
              { v: "dark", label: t.themes.dark },
              { v: "system", label: t.themes.system },
            ]}
            onPick={setTheme}
          />
        </Row>
        <Row title={t.voice} note={stt?.ready ? t.voiceReady : t.voiceNote}>
          {!stt?.ready && <InstallButton kind="voice" label={t.install} />}
        </Row>
        <Row title={t.readAloud} note={ttsAvailable() ? t.readAloudNote : t.unavailable}>
          {ttsAvailable() && <Choice label={t.readAloud} value={ttsEnabled} options={onOff} onPick={setTtsEnabled} />}
        </Row>
        <Row title={t.think} note={t.thinkNote}>
          <Choice label={t.think} value={enableThink} options={onOff} onPick={setEnableThink} />
        </Row>
        <Row title={t.style} note={t.styleNote}>
          <Choice
            label={t.style}
            value={temperature}
            options={[
              { v: 0.2, label: t.styles.precise },
              { v: 0.6, label: t.styles.normal },
              { v: 0.9, label: t.styles.creative },
            ]}
            onPick={setTemperature}
          />
        </Row>
        <Row title={t.power} note={t.powerNote}>
          <Choice<PowerMode>
            label={t.power}
            value={powerMode}
            options={[
              { v: "efficiency", label: t.powers.efficiency },
              { v: "balanced", label: t.powers.balanced },
              { v: "burst", label: t.powers.burst },
            ]}
            onPick={setPowerMode}
          />
        </Row>
        <DeviceRow />
        <UpdateRow />
        <div className="pt-2">
          <button className={bigPlain} onClick={() => setLicenses(true)}>
            <ScrollText className="w-4 h-4" strokeWidth={1.6} />
            {t.licenses}
          </button>
        </div>
      </div>
      {licenses && <LicensesModal onClose={() => setLicenses(false)} />}
    </div>
  );
}
