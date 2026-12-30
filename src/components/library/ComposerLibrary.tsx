import { FolderSearch, X } from "lucide-react";
import type { ReactNode } from "react";
import type { ChatText } from "../../lib/chatText";
import { isSmallModel } from "../../lib/document";
import { searchable } from "../../lib/library";
import { useStudioStore } from "../../stores/useStudioStore";
import type { LibraryStatus } from "../../types/studio";

/** Above the question: that it is about "내 문서", and what cannot be found there yet. */
export function ComposerLibrary({
  t,
  status,
  withMedia,
  onRemove,
}: {
  t: ChatText;
  status: LibraryStatus | null;
  withMedia: boolean;
  onRemove: () => void;
}) {
  const { target, activeModelId, setActiveTab } = useStudioStore();
  const folders = status?.folders ?? [];
  const link = (text: string, tab: "library" | "models") => (
    <button type="button" onClick={() => setActiveTab(tab)} className="underline text-npu cursor-pointer">
      {text}
    </button>
  );
  const notes: [string, ReactNode][] = [];
  if (target === "remote") notes.push(["remote", t.documentRemote]);
  if (withMedia) notes.push(["media", t.libraryPicture]);
  if (status && !folders.length) notes.push(["none", link(t.libraryPick, "library")]);
  else if (folders.some((f) => f.read < f.total)) notes.push(["preparing", t.libraryPreparing]);
  if (status?.meaning === "noModel" && folders.length) {
    notes.push([
      "words",
      <>
        {t.libraryWords} {link(t.libraryMeaning, "library")}
      </>,
    ]);
  }
  return (
    <>
      <div className="inline-flex max-w-full items-center gap-2 rounded-[6px] border border-line bg-raised pl-3 pr-1.5 py-1 text-[13px]">
        <FolderSearch className="w-4 h-4 shrink-0 text-npu" strokeWidth={1.6} />
        <span className="font-medium shrink-0">{t.library}</span>
        {folders.length > 0 && (
          <span className="min-w-0 truncate text-muted" title={folders.map((f) => f.path).join("\n")}>
            {folders.length === 1 ? folders[0].name : t.libraryFolders(folders.length)} · {t.libraryFiles(searchable(status))}
          </span>
        )}
        <button type="button" title={t.remove} aria-label={`${t.remove}: ${t.library}`} onClick={onRemove} className="p-1.5 text-muted hover:text-fg cursor-pointer">
          <X className="w-3.5 h-3.5" strokeWidth={1.8} />
        </button>
      </div>
      {notes.map(([key, note]) => (
        <div key={key} className="text-[12.5px] text-muted">
          {note}
        </div>
      ))}
      {isSmallModel(activeModelId) && (
        <div className="text-[12.5px] text-warn">
          {t.documentSmallModel} {link(t.documentChangeModel, "models")}
        </div>
      )}
    </>
  );
}

/** An empty chat about "내 문서". */
export function LibraryStart({ t }: { t: ChatText }) {
  return (
    <div className="min-h-full grid place-items-center">
      <div className="max-w-[520px] text-center space-y-2 break-keep">
        <FolderSearch className="w-7 h-7 mx-auto text-brand" strokeWidth={1.6} />
        <h1 className="text-[20px] font-semibold">{t.libraryWhat}</h1>
        <p className="text-[13.5px] text-muted">{t.libraryWhatNote}</p>
      </div>
    </div>
  );
}
