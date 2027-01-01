import { Check, Download, X } from "lucide-react";
import { useEffect } from "react";
import { modelPicks, noticeText } from "../../lib/beginner";
import { engineLabel } from "../../lib/engineLabel";
import { modelsForTarget, replacementModel } from "../../lib/storeLogic";
import { useModelStore } from "../../stores/useModelStore";
import { useStudioStore } from "../../stores/useStudioStore";
import { EngineChip, EngineLegend } from "../store/EngineLegend";
import { LicenseConsentModal } from "../store/LicenseConsentModal";
import { bigPlain, bigPrimary, card, Progress } from "./ui";
import { useBeginnerText } from "./useBeginnerText";

export function BeginnerModels() {
  const t = useBeginnerText();
  const { models, target, activeModelId, selectModel, catalogLoaded, isStreaming, hardware, language } = useStudioStore();
  const { snapshot, snapshotError, transfer, notice, refresh, obtain, cancelTransfer, dismissNotice } = useModelStore();

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const mine = modelsForTarget(models, target);
  const picks = snapshot ? modelPicks(snapshot, target, hardware?.totalRamGb ?? null) : [];
  // Elsewhere every model is a GGUF, so there is nothing to tell apart.
  const choice = target === "wos";
  const readError = snapshotError ?? snapshot?.geniexError;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5">
      <div className="max-w-[720px] mx-auto space-y-6">
        {notice && (
          <div
            role="status"
            className={`${card} !py-2.5 flex items-start gap-2 text-[13.5px] ${notice.ok ? "text-ok" : "text-warn"}`}
          >
            <span className="flex-1 min-w-0 break-words">{noticeText(notice, t)}</span>
            <button aria-label={t.closeNotice} onClick={dismissNotice} className="cursor-pointer w-6 h-6 grid place-items-center">
              <X className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>
        )}
        {readError && (
          <p className="text-[13.5px] text-warn break-words">{t.modelsUnreadable(readError)}</p>
        )}
        {transfer && (
          <div className={`${card} flex items-center gap-4`}>
            <div className="flex-1 min-w-0">
              <Progress stage={transfer.stage} pct={transfer.pct} />
            </div>
            <button className={bigPlain} onClick={() => void cancelTransfer()}>
              {t.cancel}
            </button>
          </div>
        )}

        <section className="space-y-2.5">
          <h2 className="text-[16px] font-semibold">{t.myModels}</h2>
          {mine.length === 0 && (
            <p className="text-[13.5px] text-muted">
              {catalogLoaded ? t.noModels : t.checkingModels}
            </p>
          )}
          {mine.map((m) => {
            // "in use" exactly when the chat would keep this model.
            const active = replacementModel(activeModelId, [m]) === undefined;
            return (
              <div key={m.id} className={`${card} flex items-center gap-3 ${active ? "!border-ok/50" : ""}`}>
                <div className="flex-1 min-w-0">
                  <div className="text-[14.5px] font-semibold flex flex-wrap items-center gap-x-2">
                    <span className="truncate" title={m.id}>
                      {m.displayName}
                    </span>
                    {choice && <EngineChip engine={engineLabel(m.category === "aihub", true, language)} />}
                  </div>
                  <div className="text-[13px] text-muted">
                    {m.capabilities.includes("Vision") ? t.textAndPhotos : t.textOnly} · {m.estRamGb.toFixed(1)} GB
                  </div>
                </div>
                {active ? (
                  <span className="text-[13.5px] text-ok flex items-center gap-1.5 shrink-0">
                    <Check className="w-4 h-4" strokeWidth={1.8} />
                    {t.inUse}
                  </span>
                ) : (
                  <button className={bigPlain} disabled={isStreaming} onClick={() => selectModel(m)}>
                    {t.use}
                  </button>
                )}
              </div>
            );
          })}
        </section>

        {picks.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="text-[16px] font-semibold">{t.getModels}</h2>
            {picks.map((p, i) => (
              <div key={p.entry.id} className={`${card} flex items-center gap-3`}>
                <div className="flex-1 min-w-0">
                  <div className="text-[14.5px] font-semibold flex flex-wrap items-center gap-x-2">
                    {t.picks[p.kind].title}
                    {choice && <EngineChip engine={engineLabel(p.entry.source === "aihub", true, language)} />}
                    {i === 0 && mine.length === 0 && (
                      <span className="text-[12px] font-normal px-1.5 rounded border border-npu/40 text-npu">{t.recommended}</span>
                    )}
                  </div>
                  <div className="text-[13px] text-muted break-keep">{t.picks[p.kind].why}</div>
                  <div className="text-[12.5px] text-muted">{p.entry.name}</div>
                </div>
                <button
                  className={i === 0 && mine.length === 0 ? bigPrimary : bigPlain}
                  disabled={transfer !== null}
                  onClick={() => void obtain(p.entry, p.entry.defaultQuant ?? "")}
                >
                  <Download className="w-4 h-4" strokeWidth={1.6} />
                  {t.get}
                </button>
              </div>
            ))}
            <p className="text-[13px] text-muted">{t.modelsNote}</p>
          </section>
        )}

        {choice && mine.length + picks.length > 0 && <EngineLegend snapdragon className="text-[13px]" />}
      </div>
      <LicenseConsentModal />
    </div>
  );
}
