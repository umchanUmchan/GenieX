import { FileSearch, FileText, FileX, TriangleAlert, X } from "lucide-react";
import { createContext, useEffect, useRef, useState } from "react";
import type { ChatText } from "../../lib/chatText";
import { evidence, passageText, sentences, withoutCitations } from "../../lib/document";
import { documentOpen } from "../../lib/tauri";
import type { AnswerSources } from "../../types/studio";

/** For the passage numbers inside a reply: which one is picked, and how to pick another. */
export const SourceChoice = createContext<{ selected: number; title: string; select: (n: number) => void } | null>(null);

/** The number of a source, in a reply and beside the text it stands for. */
export function SourceNumber({ n, active, title, onClick }: { n: number; active: boolean; title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={`${title} ${n}`}
      aria-pressed={active}
      onClick={onClick}
      className={`inline-grid place-items-center min-w-5 h-5 px-1 rounded-[4px] border border-npu align-[1px] text-[11.5px] font-semibold leading-none no-underline cursor-pointer ${
        active ? "bg-npu text-canvas" : "bg-transparent text-npu hover:bg-npu/10"
      }`}
    >
      {n}
    </button>
  );
}

/** Under a reply: what to check, and what was not read. */
export function SourceNotes({
  t,
  sources,
  answer,
  open,
  onOpen,
  without,
}: {
  t: ChatText;
  sources: AnswerSources;
  answer: string;
  open: boolean;
  onOpen: () => void;
  /** Offered when the document had no answer: the question may not be about it. */
  without?: { disabled: boolean; ask: () => void };
}) {
  const nearest = sources.basis === "missing" ? sources.passages[0] : undefined;
  const notes = [
    sources.otherLanguage && t.sourceOtherLanguage,
    sources.leftOut && t.sourceLeftOut(sources.leftOut),
    sources.readPercent && t.sourcePart(sources.readPercent),
    sources.unfound?.length
      ? t.sourceUnfound(sources.unfound.join(" / "))
      : sources.basis !== "missing" && /\d/.test(withoutCitations(answer)) && t.sourceCheck,
  ].filter((n): n is string => Boolean(n));
  const askWithout = without && (
    <button
      type="button"
      disabled={without.disabled}
      onClick={without.ask}
      className="px-3 py-1 min-h-8 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
    >
      <FileX className="w-3.5 h-3.5" strokeWidth={1.6} />
      {t.wrongWithout.title}
    </button>
  );
  return (
    <div className="mt-2.5 space-y-1.5 text-[12.5px]">
      {nearest && (
        <section aria-label={t.sourceNearest} className="rounded-[6px] border-2 border-npu bg-npu/5 px-3.5 py-3 text-[13.5px] leading-relaxed">
          <div className="flex items-center gap-1.5 font-semibold text-[14px] text-fg">
            <FileSearch className="w-4 h-4 shrink-0 text-npu" strokeWidth={1.8} />
            {t.sourceNearest}
          </div>
          <div className="mt-0.5 text-[12.5px] text-muted">{t.sourceNearestHint}</div>
          <div className="mt-2 max-h-[240px] overflow-y-auto rounded-[4px] bg-canvas border border-line px-3 py-2 text-fg break-words">
            {(nearest.head || nearest.page) && (
              <div className="flex items-start gap-2 font-semibold">
                <span className="min-w-0 flex-1">{nearest.head}</span>
                {nearest.page && <span className="shrink-0 text-[12px] font-normal text-muted">{t.sourcePage(nearest.page)}</span>}
              </div>
            )}
            <div className="whitespace-pre-wrap">{passageText(nearest)}</div>
          </div>
          {askWithout && <div className="mt-2 flex">{askWithout}</div>}
        </section>
      )}
      {!nearest && askWithout && <div className="flex">{askWithout}</div>}
      {notes.map((n) => (
        <div key={n} className="flex items-start gap-1.5 text-warn break-words min-w-0">
          <TriangleAlert className="w-3.5 h-3.5 mt-[3px] shrink-0" strokeWidth={1.6} />
          <span className="min-w-0">{n}</span>
        </div>
      ))}
      {!open && sources.basis !== "missing" && sources.passages.length > 0 && (
        <button type="button" onClick={onOpen} className="underline text-npu cursor-pointer">
          {t.sourceShow}
        </button>
      )}
    </div>
  );
}

/**
 * The passages a reply rests on, beside it. Shown as plain text only: a document is untrusted, and
 * so are links and pictures in it.
 */
export function SourcePanel({
  t,
  sources,
  answer,
  selected,
  onSelect,
  onClose,
}: {
  t: ChatText;
  sources: AnswerSources;
  answer: string;
  /** Counted from 1. */
  selected: number;
  onSelect: (n: number) => void;
  onClose: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const chosen = useRef<HTMLElement>(null);
  // The braces matter: newer WebView2 versions return a promise here, which React would take for a
  // clean-up function and take the whole window down.
  useEffect(() => {
    void chosen.current?.scrollIntoView({ block: "nearest" });
  }, [selected, sources]);
  useEffect(() => setFailed(false), [sources]);

  return (
    <aside
      aria-label={t.sources}
      className="absolute inset-y-0 right-0 z-20 w-[min(360px,100%)] shadow-xl @[760px]:static @[760px]:shadow-none shrink-0 flex flex-col bg-pane border-l border-line"
    >
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-line">
        <span className="font-semibold text-[14px] shrink-0">{t.sources}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted" title={sources.name}>
          {sources.name}
        </span>
        <button type="button" title={t.sourceClose} aria-label={t.sourceClose} onClick={onClose} className="p-1 text-muted hover:text-fg cursor-pointer">
          <X className="w-4 h-4" strokeWidth={1.6} />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 [word-break:keep-all]">
        {sources.basis === "similar" && <p className="mb-3 text-[12.5px] text-muted">{t.sourceSimilar}</p>}
        {sources.passages.map((p, i) => {
          const at = evidence(p, answer);
          const active = selected === i + 1;
          return (
            <section
              key={p.n}
              ref={active ? chosen : undefined}
              className={`space-y-2 text-[13px] leading-relaxed ${i ? "mt-4 pt-4 border-t border-line" : ""}`}
            >
              <div className="flex items-start gap-2">
                <SourceNumber n={i + 1} active={active} title={t.sources} onClick={() => onSelect(i + 1)} />
                <h2 className="min-w-0 flex-1 font-semibold break-words">{p.head}</h2>
                {p.page && <span className="shrink-0 text-[12px] text-muted">{t.sourcePage(p.page)}</span>}
              </div>
              {p.text && (
                <p className="whitespace-pre-wrap break-words">
                  <Marked text={p.text} sentence={at.sentence} />
                </p>
              )}
              {p.rows && (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[12.5px]">
                    <tbody>
                      {p.rows.map((row, y) => (
                        <tr key={y} className={y === at.row ? "bg-mark font-semibold" : y === 0 ? "bg-raised font-semibold" : ""}>
                          {row.map((cell, x) => (
                            <td key={x} className="border border-line px-2 py-1 align-top">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {sources.path && (
        <div className="p-3 border-t border-line space-y-1.5">
          <button
            type="button"
            onClick={() => void documentOpen(sources.path!).then(() => setFailed(false), () => setFailed(true))}
            className="w-full min-h-8 px-3 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" strokeWidth={1.6} />
            {t.sourceOpen}
          </button>
          {failed && <div className="text-[12.5px] text-warn">{t.sourceOpenFailed}</div>}
        </div>
      )}
    </aside>
  );
}

function Marked({ text, sentence }: { text: string; sentence: number }) {
  const part = sentences(text)[sentence];
  const at = part === undefined ? -1 : text.indexOf(part);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-mark text-fg rounded-[2px]">{part}</mark>
      {text.slice(at + part.length)}
    </>
  );
}
