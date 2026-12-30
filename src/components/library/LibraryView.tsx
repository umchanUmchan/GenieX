import { Check, Download, FolderPlus, MessageSquare, Pause, Play, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { noticeText } from "../../lib/beginner";
import { chatText } from "../../lib/chatText";
import { searchable } from "../../lib/library";
import { libraryText, sizeText, type LibraryText } from "../../lib/libraryText";
import { useLibraryStatus, useLibraryStore } from "../../stores/useLibraryStore";
import { SEARCH_MODEL, useModelStore } from "../../stores/useModelStore";
import { useStudioStore } from "../../stores/useStudioStore";
import type { LibraryFolder, LibraryStatus } from "../../types/studio";
import { bigPlain, bigPrimary, card, Progress } from "../beginner/ui";
import { useBeginnerText } from "../beginner/useBeginnerText";
import { LicenseConsentModal } from "../store/LicenseConsentModal";

/** "내 문서": the folders that are searched, and how far that is prepared. */
export function LibraryView() {
  const { uiMode, language, isStreaming, newSession, setLibrary } = useStudioStore();
  const t = libraryText(uiMode, language);
  const status = useLibraryStatus(true);
  const { addFolder, folderProblem, error, dismiss } = useLibraryStore();
  const dismissNotice = useModelStore((s) => s.dismissNotice);
  // What went wrong on an earlier visit, or on the Models page.
  useEffect(() => {
    dismiss();
    dismissNotice();
  }, [dismiss, dismissNotice]);
  if (!status) return <div className="flex-1">{error && <p className="p-5 text-[13.5px] text-warn">{t.failed(error)}</p>}</div>;

  const none = status.folders.length === 0;
  const pick = (
    <button className={none ? bigPrimary : bigPlain} onClick={() => void addFolder(t.pickTitle)}>
      <FolderPlus className="w-4 h-4" strokeWidth={1.6} />
      {none ? t.pick : t.add}
    </button>
  );
  const problem = (folderProblem || error) && (
    <p role="alert" className="text-[13.5px] text-warn break-words">
      {folderProblem ? t.folderProblems[folderProblem] : t.failed(error!)}
    </p>
  );
  const ask = () => {
    newSession();
    setLibrary(true);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-5 break-keep">
      <div className="@container max-w-[860px] mx-auto space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-[20px] font-semibold">{t.title}</h1>
            <p className="mt-1 text-[13.5px] text-muted">{searchable(status) > 0 && (status.reading || status.meaning === "working") ? t.introBusy : t.intro}</p>
          </div>
          {!none && (
            <button className={`${bigPrimary} shrink-0`} disabled={isStreaming || searchable(status) === 0} onClick={ask}>
              <MessageSquare className="w-4 h-4" strokeWidth={1.6} />
              {t.ask}
            </button>
          )}
        </div>

        {none ? (
          <section className={`${card} !p-6 space-y-3`}>
            <h2 className="text-[17px] font-semibold">{t.pickTitle}</h2>
            <p className="text-[13.5px] text-muted">{t.pickNote}</p>
            {pick}
            {problem}
          </section>
        ) : (
          status.folders.map((f) => <Folder key={f.id} t={t} folder={f} status={status} />)
        )}
        {status.tooMany && <p className="text-[13px] text-muted">{t.tooMany(status.maxFiles)}</p>}
        {!none && (
          <div className="space-y-2">
            {pick}
            {problem}
          </div>
        )}
        <Meaning t={t} status={status} />
        {status.problemCount > 0 && <Problems t={t} status={status} />}
        {!none && <Data t={t} status={status} />}
      </div>
      <LicenseConsentModal />
    </div>
  );
}

/** A button that asks once more before it does what cannot be taken back. */
function Sure({ label, question, cancel, disabled, onYes }: { label: string; question: string; cancel: string; disabled?: boolean; onYes: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button className={`${bigPlain} shrink-0`} disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-label={question} className="basis-full flex flex-wrap items-center gap-2 rounded-[6px] bg-raised px-3 py-2 text-[13.5px]">
      <span className="flex-1 min-w-[220px]">{question}</span>
      <button
        autoFocus
        className={bigPlain}
        onClick={() => {
          setAsking(false);
          onYes();
        }}
      >
        {label}
      </button>
      <button className={bigPlain} onClick={() => setAsking(false)}>
        {cancel}
      </button>
    </div>
  );
}

function Bar({ label, part, whole, note }: { label: string; part: number; whole: number; note: ReactNode }) {
  const done = part >= whole;
  return (
    <div className="space-y-1.5 min-w-0">
      <div className={`flex items-center gap-1.5 text-[13.5px] ${done ? "text-ok" : ""}`}>
        {done && <Check className="w-4 h-4" strokeWidth={1.8} />}
        {label}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={whole}
        aria-valuenow={part}
        className="h-1.5 bg-line rounded-full overflow-hidden"
      >
        <div className={`h-full ${done ? "bg-ok" : "bg-npu"}`} style={{ width: `${whole ? (part / whole) * 100 : 100}%` }} />
      </div>
      <div className="text-[12.5px] text-muted">{note}</div>
    </div>
  );
}

function Folder({ t, folder: f, status }: { t: LibraryText; folder: LibraryFolder; status: LibraryStatus }) {
  const { removeFolder, pauseFolder } = useLibraryStore();
  const readable = f.total - f.failed;
  const hasMeaning = ["working", "battery", "paused", "ready"].includes(status.meaning);
  const complete = f.read === f.total && (!hasMeaning || f.understood === readable);
  const looking = f.total === 0 && status.reading && !f.missing && !f.paused;
  const ready = (n: number, whole: number) => (n === whole ? t.allReady(n) : t.someReady(n));
  const rest = f.paused ? t.paused : t.newest;
  return (
    <section aria-label={f.name} className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-[200px]">
          <span className="text-[14.5px] font-semibold">{f.name}</span>{" "}
          <span className="text-[13px] text-muted break-all">
            {f.path} · {t.files(f.total)}
          </span>
        </div>
        {(!complete || f.paused) && (
          <button className={bigPlain} onClick={() => void pauseFolder(f.id, !f.paused)}>
            {f.paused ? <Play className="w-4 h-4" strokeWidth={1.6} /> : <Pause className="w-4 h-4" strokeWidth={1.6} />}
            {f.paused ? t.resume : t.pause}
          </button>
        )}
        <Sure label={t.remove} question={t.removeAsk} cancel={t.cancel} onYes={() => void removeFolder(f.id)} />
      </div>
      {f.missing && <p className="text-[13px] text-warn">{t.missing}</p>}
      {looking && <p className="text-[13px] text-muted">{t.looking}...</p>}
      {f.total === 0 && !looking && !f.missing && !f.paused && <p className="text-[13px] text-muted">{t.noDocuments}</p>}
      {f.total > 0 && (
        <div className={`grid gap-4 ${hasMeaning ? "@[560px]:grid-cols-2" : ""}`}>
          <Bar
            label={t.byWords}
            part={f.read}
            whole={f.total}
            note={[ready(f.read - f.failed, f.read === f.total ? readable : f.total), f.read < f.total && rest].filter(Boolean).join(" · ")}
          />
          {hasMeaning && (
            <Bar
              label={t.byMeaning}
              part={f.understood}
              whole={readable}
              note={[
                ready(f.understood, readable),
                f.understood < readable && !f.paused && status.secondsLeft !== null && t.left(status.secondsLeft),
                f.understood < readable && rest,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          )}
        </div>
      )}
    </section>
  );
}

/** The search model: what it is for before it is downloaded, and how it does after that. */
function Meaning({ t, status }: { t: LibraryText; status: LibraryStatus }) {
  const bt = useBeginnerText();
  const { transfer, notice, cancelTransfer, obtainSearchModel, removeSearchModel, dismissNotice } = useModelStore();
  const { refresh, retry, goOnWithBattery } = useLibraryStore();
  const { meaning } = status;
  const note = {
    noEngine: t.meaningNoEngine,
    noModel: t.meaningNote,
    working: t.meaningWorking,
    battery: t.meaningBattery,
    failed: t.meaningFailed,
    paused: t.meaningPaused,
    ready: t.meaningReady,
  }[meaning];
  const mine = transfer?.key === SEARCH_MODEL.id;
  return (
    <section aria-label={t.byMeaning} className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[240px]">
          <h2 className="text-[14.5px] font-semibold">
            {t.byMeaning}
            {meaning === "noModel" && <span className="ml-2 text-[13px] font-normal text-muted">{t.meaningFacts}</span>}
          </h2>
          <p className={`text-[13.5px] ${meaning === "failed" ? "text-warn" : "text-muted"}`}>{note}</p>
          {meaning === "noModel" && <p className="text-[12.5px] text-muted">{t.meaningFrom}</p>}
          {meaning === "noModel" && status.engineToo && <p className="text-[12.5px] text-muted">{t.meaningEngine}</p>}
        </div>
        {meaning === "noModel" && !mine && (
          <button className={bigPlain} disabled={transfer !== null} onClick={() => void obtainSearchModel().then(() => refresh())}>
            <Download className="w-4 h-4" strokeWidth={1.6} />
            {t.meaningGet}
          </button>
        )}
        {meaning === "battery" && (
          <button className={bigPlain} onClick={() => void goOnWithBattery()}>
            {t.meaningOnBattery}
          </button>
        )}
        {meaning === "failed" && (
          <button className={bigPlain} onClick={() => void retry()}>
            {t.meaningAgain}
          </button>
        )}
        {["working", "battery", "failed", "paused", "ready"].includes(meaning) && (
          <Sure label={t.modelRemove} question={t.modelRemoveAsk} cancel={t.cancel} onYes={() => void removeSearchModel().then(() => refresh())} />
        )}
      </div>
      {mine && (
        <div className="flex items-center gap-4">
          <div className="flex-1 min-w-0">
            <Progress stage={transfer.stage} pct={transfer.pct} />
          </div>
          <button className={bigPlain} onClick={() => void cancelTransfer()}>
            {t.cancel}
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className={`flex items-start gap-2 text-[13.5px] ${notice.ok ? "text-ok" : "text-warn"}`}>
          <span className="flex-1 min-w-0 break-words">{noticeText(notice, bt)}</span>
          <button aria-label={bt.closeNotice} onClick={dismissNotice} className="cursor-pointer w-6 h-6 grid place-items-center">
            <X className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>
      )}
      {meaning === "noModel" && <p className="pt-3 border-t border-line text-[13px] text-muted">{t.meaningWithout}</p>}
    </section>
  );
}

function Problems({ t, status }: { t: LibraryText; status: LibraryStatus }) {
  const { uiMode, language } = useStudioStore();
  const retry = useLibraryStore((s) => s.retry);
  const errors: Record<string, string> = {
    ...Object.fromEntries(Object.entries(chatText(uiMode, language).documentErrors).map(([code, e]) => [code, e.title])),
    ...t.errors,
  };
  const groups = new Map<string, typeof status.problems>();
  for (const p of status.problems) groups.set(p.error, [...(groups.get(p.error) ?? []), p]);
  return (
    <section aria-label={t.problems(status.problemCount)} className={`${card} space-y-2`}>
      <div className="flex items-center gap-3">
        <h2 className="flex-1 text-[14.5px] font-semibold">{t.problems(status.problemCount)}</h2>
        <button className={bigPlain} disabled={status.reading} onClick={() => void retry()}>
          {t.retry}
        </button>
      </div>
      <table className="w-full table-fixed text-[13.5px]">
        <thead>
          <tr className="text-left text-[12.5px] text-muted">
            <th className="w-[45%] font-normal py-1.5 pr-3">{t.problemFile}</th>
            <th className="font-normal py-1.5">{t.problemWhy}</th>
          </tr>
        </thead>
        <tbody>
          {[...groups].map(([error, files]) => (
            <tr key={error} className="border-t border-line align-top">
              <td className="py-2 pr-3 break-all">
                {files.length < 4 ? (
                  files.map((f) => (
                    <div key={f.path} title={f.path}>
                      {f.name}
                    </div>
                  ))
                ) : (
                  <details>
                    <summary className="cursor-pointer">
                      {files[0].name} {t.problemMore(files.length - 1)}
                    </summary>
                    {files.slice(1).map((f) => (
                      <div key={f.path} title={f.path} className="pl-4">
                        {f.name}
                      </div>
                    ))}
                  </details>
                )}
              </td>
              <td className="py-2 text-muted">{errors[error] ?? error}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {status.problems.length < status.problemCount && <p className="text-[12.5px] text-muted">{t.problemsShown(status.problems.length)}</p>}
    </section>
  );
}

function Data({ t, status }: { t: LibraryText; status: LibraryStatus }) {
  const clear = useLibraryStore((s) => s.clear);
  return (
    <section aria-label={t.data(sizeText(status.bytes))} className={`${card} flex flex-wrap items-center gap-3`}>
      <div className="flex-1 min-w-[240px]">
        <h2 className="text-[14.5px] font-semibold">{t.data(sizeText(status.bytes))}</h2>
        <p className="text-[13.5px] text-muted">{t.dataNote}</p>
      </div>
      <Sure label={t.clear} question={t.clearAsk} cancel={t.cancel} onYes={() => void clear()} />
    </section>
  );
}
