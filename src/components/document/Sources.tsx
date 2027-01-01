import { FileSearch, FileText, FileX, FolderPlus, ImageIcon, MessageSquare, TriangleAlert, X } from "lucide-react";
import { createContext, useEffect, useRef, useState } from "react";
import type { ChatText } from "../../lib/chatText";
import { evidence, passageText, sentences, withoutCitations } from "../../lib/document";
import { filesOf } from "../../lib/library";
import { documentOpen } from "../../lib/tauri";
import { useStudioStore } from "../../stores/useStudioStore";
import type { AnswerSources, LibraryFile, Passage } from "../../types/studio";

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

const small =
  "px-3 py-1 min-h-8 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed";

/** Under a reply: what to check, and what was not read. */
export function SourceNotes({
  t,
  sources,
  answer,
  open,
  onOpen,
  without,
  library,
}: {
  t: ChatText;
  sources: AnswerSources;
  answer: string;
  open: boolean;
  onOpen: () => void;
  /** Offered when the document had no answer: the question may not be about it. */
  without?: { disabled: boolean; ask: () => void };
  /** Offered when no document in "내 문서" had an answer. */
  library?: { reword: () => void; addFolder: () => void };
}) {
  if (sources.basis === "none") {
    return sources.fromPicture ? (
      <div className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-muted">
        <ImageIcon className="w-3.5 h-3.5 mt-[3px] shrink-0" strokeWidth={1.6} />
        <span className="min-w-0">{sources.library ? t.libraryFromPicture : t.sourceFromPicture}</span>
      </div>
    ) : null;
  }
  const missing = sources.basis === "missing";
  const nearest = missing && !sources.library ? sources.passages[0] : undefined;
  const others = sources.library?.others.length ?? 0;
  const notes = [
    sources.otherLanguage && t.sourceOtherLanguage,
    sources.leftOut && t.sourceLeftOut(sources.leftOut, sources.library?.leftOutFrom),
    sources.readPercent && t.sourcePart(sources.readPercent),
    sources.unfound?.length
      ? t.sourceUnfound(sources.unfound.join(" / "))
      : sources.basis !== "missing" && !sources.claim && /\d/.test(withoutCitations(answer)) && t.sourceCheck,
  ].filter((n): n is string => Boolean(n));
  const askWithout = without && (
    <button
      type="button"
      disabled={without.disabled}
      onClick={without.ask}
      className={small}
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
      {sources.library && !missing && !(sources.claim && !others) && (
        <div className="text-muted break-words">
          {[!sources.claim && t.libraryFound(filesOf(sources.passages).map((f) => f.name).join(", ")), others > 0 && t.libraryOthers(others)].filter(Boolean).join(" · ")}
        </div>
      )}
      {sources.library?.summary && !missing && <div className="text-muted">{t.librarySummary}</div>}
      {sources.library && missing && (
        <div className="text-[13.5px] text-muted">{sources.passages.length ? t.libraryNearestHint : t.libraryNothing}</div>
      )}
      {!nearest && (askWithout || library) && (
        <div className="flex flex-wrap gap-1.5">
          {library && (
            <button type="button" onClick={library.reword} className={small}>
              <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.6} />
              {t.libraryReword}
            </button>
          )}
          {askWithout}
          {library && (
            <button type="button" onClick={library.addFolder} className={small}>
              <FolderPlus className="w-3.5 h-3.5" strokeWidth={1.6} />
              {t.libraryFolder}
            </button>
          )}
        </div>
      )}
      {notes.map((n) => (
        <div key={n} className="flex items-start gap-1.5 text-warn break-words min-w-0">
          <TriangleAlert className="w-3.5 h-3.5 mt-[3px] shrink-0" strokeWidth={1.6} />
          <span className="min-w-0">{n}</span>
        </div>
      ))}
      {!open && !nearest && sources.passages.length > 0 && (
        <button type="button" onClick={onOpen} className="underline text-npu cursor-pointer">
          {missing ? t.libraryNearestShow : t.sourceShow}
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
  onOnly,
  onClose,
}: {
  t: ChatText;
  sources: AnswerSources;
  answer: string;
  /** Counted from 1. */
  selected: number;
  onSelect: (n: number) => void;
  /** Asks the question again about one file of "내 문서". Missing while that is not possible. */
  onOnly?: (file: LibraryFile) => void;
  onClose: () => void;
}) {
  /** The file that could not be opened. */
  const [failed, setFailed] = useState<string | null>(null);
  const chosen = useRef<HTMLElement>(null);
  // The braces matter: newer WebView2 versions return a promise here, which React would take for a
  // clean-up function and take the whole window down.
  useEffect(() => {
    void chosen.current?.scrollIntoView({ block: "nearest" });
  }, [selected, sources]);
  useEffect(() => setFailed(null), [sources]);
  const { library, path } = sources;
  const missing = sources.basis === "missing";
  const open = (file: string) => void documentOpen(file).then(() => setFailed(null), () => setFailed(file));
  const title = library && missing ? t.libraryNearest : t.sources;
  const actions = (file: LibraryFile) => (
    <>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => open(file.path)} className={small}>
          <FileText className="w-3.5 h-3.5" strokeWidth={1.6} />
          {t.libraryOpen}
        </button>
        <button type="button" disabled={!onOnly} onClick={() => onOnly?.(file)} className={small}>
          <FileSearch className="w-3.5 h-3.5" strokeWidth={1.6} />
          {t.libraryOnly}
        </button>
      </div>
      {failed === file.path && <div className="text-[12.5px] text-warn">{t.sourceOpenFailed}</div>}
    </>
  );

  return (
    <aside
      aria-label={title}
      className="absolute inset-y-0 right-0 z-20 w-[min(360px,100%)] shadow-xl @[760px]:static @[760px]:shadow-none shrink-0 flex flex-col bg-pane border-l border-line"
    >
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-line">
        <span className="font-semibold text-[14px] shrink-0">{title}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-muted" title={sources.name}>
          {!library && sources.name}
        </span>
        <button type="button" title={t.sourceClose} aria-label={t.sourceClose} onClick={onClose} className="p-1 text-muted hover:text-fg cursor-pointer">
          <X className="w-4 h-4" strokeWidth={1.6} />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 [word-break:keep-all]">
        {sources.basis === "similar" && <p className="mb-3 text-[12.5px] text-muted">{t.sourceSimilar}</p>}
        {sources.passages.map((p, i) => {
          const at = evidence(p, sources.claim ?? answer);
          const active = selected === i + 1;
          return (
            <section
              key={p.n}
              ref={active ? chosen : undefined}
              className={`space-y-2 text-[13px] leading-relaxed ${i ? "mt-4 pt-4 border-t border-line" : ""}`}
            >
              <div className="flex items-start gap-2">
                {!(library && missing) && <SourceNumber n={i + 1} active={active} title={t.sources} onClick={() => onSelect(i + 1)} />}
                {p.file ? (
                  <FileName t={t} file={p.file} />
                ) : (
                  <>
                    <h2 className="min-w-0 flex-1 font-semibold break-words">{p.head}</h2>
                    {p.page && <span className="shrink-0 text-[12px] text-muted">{t.sourcePage(p.page)}</span>}
                  </>
                )}
              </div>
              {p.file && <PassageHead t={t} passage={p} />}
              <PassageBody passage={p} {...at} />
              {p.file && actions(p.file)}
            </section>
          );
        })}
        {library && library.others.length > 0 && (
          <div className="mt-4 pt-4 border-t border-line text-[13px] leading-relaxed">
            <div className="text-muted">{t.libraryOthersTitle}</div>
            {library.others.map((p, i) => (
              <section key={i} className={`space-y-2 mt-2 ${i ? "pt-4 mt-4 border-t border-line" : ""}`}>
                {p.file && <FileName t={t} file={p.file} />}
                <PassageHead t={t} passage={p} />
                <PassageBody passage={p} />
                {p.file && actions(p.file)}
              </section>
            ))}
          </div>
        )}
      </div>
      {path && (
        <div className="p-3 border-t border-line space-y-1.5">
          <button
            type="button"
            onClick={() => open(path)}
            className="w-full min-h-8 px-3 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" strokeWidth={1.6} />
            {t.sourceOpen}
          </button>
          {failed === path && <div className="text-[12.5px] text-warn">{t.sourceOpenFailed}</div>}
        </div>
      )}
    </aside>
  );
}

/** Which of the user's files it is: contracts of two years can have the same words. */
function FileName({ t, file }: { t: ChatText; file: LibraryFile }) {
  const { uiMode, language } = useStudioStore();
  const date = new Date(file.modified).toLocaleDateString(uiMode === "beginner" && language === "ko" ? "ko-KR" : "en-US", { dateStyle: "long" });
  return (
    <div className="min-w-0 flex-1" title={file.path}>
      <h2 className="font-semibold break-all">{file.name}</h2>
      <div className="text-[12px] text-muted">
        {file.place} · {t.libraryChanged(date)}
      </div>
    </div>
  );
}

function PassageHead({ t, passage: { head, page } }: { t: ChatText; passage: Passage }) {
  if (!head && !page) return null;
  return (
    <div className="flex items-start gap-2">
      <h3 className="min-w-0 flex-1 font-semibold break-words">{head}</h3>
      {page && <span className="shrink-0 text-[12px] text-muted">{t.sourcePage(page)}</span>}
    </div>
  );
}

/** With the row or sentence marked that the reply is closest to. */
function PassageBody({ passage: p, row = -1, sentence = -1 }: { passage: Passage; row?: number; sentence?: number }) {
  return (
    <>
      {p.text && (
        <p className="whitespace-pre-wrap break-words">
          <Marked text={p.text} sentence={sentence} />
        </p>
      )}
      {p.rows && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <tbody>
              {p.rows.map((cells, y) => (
                <tr key={y} className={y === row ? "bg-mark font-semibold" : y === 0 ? "bg-raised font-semibold" : ""}>
                  {cells.map((cell, x) => (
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
    </>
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
