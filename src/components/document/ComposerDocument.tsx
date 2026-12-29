import { FileText, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import type { ChatText } from "../../lib/chatText";
import { isSmallModel } from "../../lib/document";
import { useStudioStore } from "../../stores/useStudioStore";
import type { AnswerSources, AttachedDocument } from "../../types/studio";
import type { useAttachDocument } from "./useAttachDocument";

const button =
  "shrink-0 px-2.5 py-1 min-h-8 rounded-[4px] border border-line bg-raised hover:bg-line text-fg cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed";

type Attach = ReturnType<typeof useAttachDocument>;

function size(doc: AttachedDocument, t: ChatText): string {
  return doc.pages ? t.documentPages(doc.pages) : t.documentChars(doc.chars < 100 ? doc.chars : Math.round(doc.chars / 100) * 100);
}

/** Above the question: the attached document, the one being read, or why one cannot be read. */
export function ComposerDocument({
  t,
  attach,
  past,
  withMedia,
  onRemove,
}: {
  t: ChatText;
  attach: Attach;
  /** Sources of the last reply in a chat whose document is no longer attached. */
  past?: AnswerSources;
  withMedia: boolean;
  onRemove: () => void;
}) {
  const { document: doc, activeModelId, setActiveTab, target, backendMode } = useStudioStore();
  const { reading, problem, pick, read, cancel } = attach;
  const notes = doc
    ? [
        target === "remote" && backendMode === "live" && t.documentRemote,
        withMedia && t.documentPicture,
        doc.hiddenChars > 0 && t.documentHidden(doc.hiddenChars),
        doc.incomplete && t.documentIncomplete,
        doc.unreadPages.length > 0 && t.documentUnreadPages(doc.unreadPages.slice(0, 5).join(", "), doc.unreadPages.length - 5),
      ].filter((n): n is string => Boolean(n))
    : [];

  return (
    <>
      {reading ? (
        <div role="status" className="flex items-center gap-2 text-[13px] text-npu min-w-0">
          <LoaderCircle className="w-4 h-4 shrink-0 animate-spin" strokeWidth={1.6} />
          <span className="truncate">{t.documentReading(reading)}</span>
          <button type="button" title={t.remove} aria-label={t.remove} onClick={cancel} className="p-1 text-muted hover:text-fg cursor-pointer">
            <X className="w-3.5 h-3.5" strokeWidth={1.8} />
          </button>
        </div>
      ) : (
        doc && (
          <div className="inline-flex max-w-full items-center gap-2.5 rounded-[6px] border border-line bg-raised pl-3 pr-1.5 py-1.5">
            <FileText className="w-4 h-4 shrink-0 text-npu" strokeWidth={1.6} />
            <div className="min-w-0">
              <div className="text-[13px] font-medium truncate" title={doc.name}>
                {doc.name}
              </div>
              <div className="text-[12px] text-muted">{t.documentReady(size(doc, t))}</div>
            </div>
            <button
              type="button"
              title={t.remove}
              aria-label={`${t.remove}: ${doc.name}`}
              onClick={onRemove}
              className="p-1.5 text-muted hover:text-fg cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.8} />
            </button>
          </div>
        )
      )}

      {problem && !reading && (
        <Problem key={`${problem.file.name}-${problem.code}`} t={t} problem={problem} pick={pick} read={read} cancel={cancel} />
      )}

      {doc && !reading && (
        <>
          {notes.map((n) => (
            <div key={n} className="text-[12.5px] text-muted">
              {n}
            </div>
          ))}
          {backendMode === "live" && isSmallModel(activeModelId) && (
            <div className="text-[12.5px] text-warn">
              {t.documentSmallModel}{" "}
              <button type="button" onClick={() => setActiveTab("models")} className="underline text-npu cursor-pointer">
                {t.documentChangeModel}
              </button>
            </div>
          )}
        </>
      )}

      {!doc && !reading && !problem && past && (
        <div className="flex items-center justify-between gap-3 text-[12.5px] text-muted">
          <span>{t.documentAgain}</span>
          <button
            type="button"
            className={button}
            title={past.name}
            onClick={() => void (past.path ? read({ name: past.name, path: past.path }) : pick())}
          >
            {t.documentAgainButton}
          </button>
        </div>
      )}
    </>
  );
}

function Problem({ t, problem, pick, read, cancel }: { t: ChatText; problem: NonNullable<Attach["problem"]> } & Pick<Attach, "pick" | "read" | "cancel">) {
  const [password, setPassword] = useState("");
  const { title, help } = t.documentErrors[problem.code];
  const locked = problem.code === "needsPassword" || problem.code === "wrongPassword";
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[6px] border border-line bg-pane px-3 py-2">
      <TriangleAlert className="w-4.5 h-4.5 shrink-0 text-warn" strokeWidth={1.6} />
      <div className="min-w-[200px] flex-1">
        <div className="text-[13px] font-semibold">{title}</div>
        <div className="text-[12.5px] text-muted break-words">
          {problem.file.name}: {help}
        </div>
      </div>
      {locked ? (
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (password) void read(problem.file, password);
          }}
        >
          <input
            type="password"
            autoFocus
            autoComplete="off"
            aria-label={t.documentPassword}
            placeholder={t.documentPassword}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-36 px-2 py-1 rounded-[4px] border border-line-strong bg-canvas text-[13px] outline-none focus:border-npu"
          />
          <button type="submit" disabled={!password} className={button}>
            {t.documentUnlock}
          </button>
        </form>
      ) : (
        <button type="button" onClick={() => void pick()} className={button}>
          {t.documentOther}
        </button>
      )}
      <button type="button" title={t.remove} aria-label={t.remove} onClick={cancel} className="p-1 text-muted hover:text-fg cursor-pointer">
        <X className="w-3.5 h-3.5" strokeWidth={1.8} />
      </button>
    </div>
  );
}
