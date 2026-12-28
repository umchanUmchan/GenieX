import { Check, Download, X } from "lucide-react";
import { useEffect } from "react";
import { modelPicks, noticeText } from "../../lib/beginner";
import { modelsForTarget, replacementModel } from "../../lib/storeLogic";
import { useModelStore } from "../../stores/useModelStore";
import { useStudioStore } from "../../stores/useStudioStore";
import { LicenseConsentModal } from "../store/LicenseConsentModal";
import { bigPlain, bigPrimary, card, Progress } from "./ui";
import { useBeginnerText } from "./useBeginnerText";

export function BeginnerModels() {
  const t = useBeginnerText();
  const { models, target, activeModelId, selectModel, catalogLoaded, isStreaming } = useStudioStore();
  const { snapshot, snapshotError, transfer, notice, refresh, obtain, cancelTransfer, dismissNotice } = useModelStore();

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const mine = modelsForTarget(models, target);
  const picks = snapshot ? modelPicks(snapshot, target) : [];
  const readError = snapshotError ?? snapshot?.geniexError;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5">
      <div className="max-w-[720px] mx-auto space-y-6">
        {notice && (
          <div
            role="status"
            className={`${card} !py-2.5 flex items-start gap-2 text-[13.5px] ${notice.ok ? "text-[#34D399]" : "text-[#FBBF24]"}`}
          >
            <span className="flex-1 min-w-0 break-words">{noticeText(notice, t)}</span>
            <button aria-label={t.closeNotice} onClick={dismissNotice} className="cursor-pointer w-6 h-6 grid place-items-center">
              <X className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>
        )}
        {readError && (
          <p className="text-[13.5px] text-[#FBBF24] break-words">{t.modelsUnreadable(readError)}</p>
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
            <p className="text-[13.5px] text-[#8B92A5]">
              {catalogLoaded ? t.noModels : t.checkingModels}
            </p>
          )}
          {mine.map((m) => {
            // "in use" exactly when the chat would keep this model.
            const active = replacementModel(activeModelId, [m]) === undefined;
            return (
              <div key={m.id} className={`${card} flex items-center gap-3 ${active ? "!border-[#34D399]/50" : ""}`}>
                <div className="flex-1 min-w-0">
                  <div className="text-[14.5px] font-semibold truncate" title={m.id}>
                    {m.displayName}
                  </div>
                  <div className="text-[13px] text-[#8B92A5]">
                    {m.capabilities.includes("Vision") ? t.textAndPhotos : t.textOnly} · {m.estRamGb.toFixed(1)} GB
                    {m.lane.includes("NPU") ? ` · ${t.usesNpu}` : ""}
                  </div>
                </div>
                {active ? (
                  <span className="text-[13.5px] text-[#34D399] flex items-center gap-1.5 shrink-0">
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
                    {i === 0 && mine.length === 0 && (
                      <span className="text-[12px] font-normal px-1.5 rounded border border-[#38BDF8]/40 text-[#38BDF8]">{t.recommended}</span>
                    )}
                  </div>
                  <div className="text-[13px] text-[#8B92A5]">{t.picks[p.kind].why}</div>
                  <div className="text-[12.5px] text-[#8B92A5]">{p.entry.name}</div>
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
            <p className="text-[13px] text-[#8B92A5]">{t.modelsNote}</p>
          </section>
        )}
      </div>
      <LicenseConsentModal />
    </div>
  );
}
