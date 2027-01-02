import { ScrollText, X } from "lucide-react";
import { useEffect, useState } from "react";
import summary from "../generated/license-summary.json";
import { licenseConsentList } from "../lib/tauri";
import type { LicenseConsent } from "../types/studio";

const NOT_BUNDLED = [
  "Qualcomm AI Engine Direct (QAIRT/QNN) runtime, Hexagon binaries and the Genie runtime: Qualcomm's own terms apply, so they are not redistributed. GenieX or AI Hub fetches them for you.",
  "The geniex CLI and geniex-bench: installed or downloaded by you, not shipped in this app.",
  "Python (PSF license), PyTorch (BSD), Transformers (Apache-2.0) and the packages they need: downloaded from NuGet and PyPI the first time you convert a model to GGUF.",
  "llama.cpp and whisper.cpp (MIT): downloaded on request. Only llama.cpp's model converter is carried in this app. Model weights: never bundled, each stays under its publisher's license.",
];

/** What this app contains, what it deliberately does not, and the licenses you have agreed to. */
export function LicensesModal({ onClose }: { onClose: () => void }) {
  const [consents, setConsents] = useState<LicenseConsent[]>([]);
  useEffect(() => {
    licenseConsentList().then(setConsents).catch(() => setConsents([]));
  }, []);
  const total = summary.counts.cargo + summary.counts.npm;

  return (
    <div role="dialog" aria-modal="true" aria-label="Licenses and notices" className="fixed inset-0 z-50 grid place-items-center bg-black/60">
      <div className="w-[620px] max-w-[94vw] max-h-[86vh] flex flex-col rounded-[8px] border border-line bg-pane shadow-xl">
        <header className="px-4 py-3 border-b border-line flex items-center justify-between text-[13px] font-semibold text-fg">
          <span className="flex items-center gap-2">
            <ScrollText className="w-4 h-4 text-npu" strokeWidth={1.6} />
            Licenses &amp; notices
          </span>
          <button onClick={onClose} aria-label="Close" className="text-muted hover:text-fg cursor-pointer">
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </header>
        <div className="p-4 space-y-4 overflow-y-auto text-[12px] text-muted leading-relaxed">
          <section className="space-y-1.5">
            <div className="text-[11px] font-semibold text-fg uppercase tracking-[0.06em]">Not included in this app</div>
            <ul className="m-0 pl-4 space-y-1">
              {NOT_BUNDLED.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </section>

          <section className="space-y-1.5">
            <div className="text-[11px] font-semibold text-fg uppercase tracking-[0.06em]">
              Open-source components ({total})
            </div>
            <div>
              {summary.counts.cargo} Rust crates and {summary.counts.npm} JavaScript packages, checked against the license policy
              (no GPL/AGPL/LGPL). The installer carries the full texts in THIRD_PARTY_NOTICES.md.
            </div>
            <table className="w-full text-[11.5px] font-mono-tabular">
              <tbody>
                {summary.byLicense.slice(0, 8).map((l) => (
                  <tr key={l.license} className="border-b border-line last:border-0">
                    <td className="py-1 text-fg">{l.license}</td>
                    <td className="py-1 text-right">{l.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {summary.weakCopyleft.length > 0 && (
              <div>File-level copyleft (MPL-2.0), unmodified: {summary.weakCopyleft.join(", ")}.</div>
            )}
            <div>This software is based in part on the work of the Independent JPEG Group.</div>
          </section>

          <section className="space-y-1.5">
            <div className="text-[11px] font-semibold text-fg uppercase tracking-[0.06em]">Model licenses you accepted</div>
            {consents.length === 0 ? (
              <div>None yet. You are asked once per model before it is downloaded.</div>
            ) : (
              <ul className="m-0 p-0 list-none space-y-1 font-mono-tabular text-[11.5px]">
                {consents.map((c) => (
                  <li key={c.modelId} className="flex justify-between gap-3">
                    <span className="text-fg truncate" title={c.modelId}>
                      {c.modelId}
                    </span>
                    <span className="shrink-0">
                      {c.license} · {new Date(c.acceptedAt).toLocaleDateString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
