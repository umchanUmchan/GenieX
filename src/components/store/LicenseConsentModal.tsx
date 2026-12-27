import { ExternalLink, ScrollText } from "lucide-react";
import { useState } from "react";
import { consentLines, licenseFor } from "../../lib/license";
import { openLicenseUrl } from "../../lib/tauri";
import { useModelStore } from "../../stores/useModelStore";
import { btn, btnPrimary } from "./ui";

/** Asked once per model, before its weights are downloaded. */
export function LicenseConsentModal() {
  const consent = useModelStore((s) => s.consent);
  const answer = useModelStore((s) => s.answerConsent);
  const [read, setRead] = useState(false);
  if (!consent) return null;
  const info = licenseFor(consent.entry);
  const lines = consentLines(consent.entry, info);

  const decide = (accepted: boolean) => {
    setRead(false);
    answer(accepted);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Model license"
      className="fixed inset-0 z-50 grid place-items-center bg-black/60"
    >
      <div className="w-[520px] max-w-[92vw] rounded-[8px] border border-[#232734] bg-[#12141A] shadow-xl">
        <header className="px-4 py-3 border-b border-[#232734] flex items-center gap-2 text-[13px] font-semibold text-[#E5E7EB]">
          <ScrollText className="w-4 h-4 text-[#FBBF24]" strokeWidth={1.6} />
          Model license
        </header>
        <div className="p-4 space-y-2.5 text-[12px] text-[#8B92A5] leading-relaxed">
          {lines.map((l) => (
            <p key={l} className="m-0">
              {l}
            </p>
          ))}
          {info.url && (
            <button
              type="button"
              onClick={() => void openLicenseUrl(info.url!).catch(() => {})}
              title={info.url}
              className="inline-flex items-center gap-1 text-[#38BDF8] hover:underline cursor-pointer bg-transparent border-0 p-0 text-[12px]"
            >
              <ExternalLink className="w-3 h-3" strokeWidth={1.6} />
              Read the license text
            </button>
          )}
          <label className="flex items-start gap-2 pt-1 cursor-pointer text-[#E5E7EB]">
            <input
              type="checkbox"
              checked={read}
              onChange={(e) => setRead(e.target.checked)}
              className="mt-0.5 accent-[#E31837]"
            />
            <span>I have read the license of this model and will follow it.</span>
          </label>
        </div>
        <footer className="px-4 py-3 border-t border-[#232734] flex justify-end gap-2">
          <button className={btn} onClick={() => decide(false)}>
            Cancel
          </button>
          <button className={btnPrimary} disabled={!read} onClick={() => decide(true)}>
            Accept and download
          </button>
        </footer>
      </div>
    </div>
  );
}
