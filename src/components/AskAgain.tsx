import { FileSearch, FileX, Frown, Layers, MessageSquarePlus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { biggerModel, lastQuestion } from "../lib/askAgain";
import type { ChatText } from "../lib/chatText";
import { useModelStore } from "../stores/useModelStore";
import { useStudioStore } from "../stores/useStudioStore";
import type { ChatTurn, ModelCatalogEntry } from "../types/studio";

export type AgainChoice = "again" | "check" | "without" | "bigger" | "new";

/** "This answer looks wrong", and what can help. Sits in the row under a reply. */
export function AskAgain({
  t,
  turns,
  imageBlock,
  disabled,
  onChoose,
}: {
  t: ChatText;
  turns: ChatTurn[];
  /** Why the model in use cannot take pictures. */
  imageBlock: string | null;
  disabled: boolean;
  onChoose: (choice: AgainChoice, bigger?: ModelCatalogEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const { models, activeModelId, target, hardware, setActiveTab } = useStudioStore();
  const { snapshot, snapshotError, refresh } = useModelStore();
  const last = lastQuestion(turns, imageBlock !== null);
  const heard = Boolean(last?.turn.audios?.length) || last?.lost === "audio";
  const vision = Boolean(last?.images.length) || last?.lost === "image";
  const document = Boolean(last?.document) || last?.library === true;
  const found = biggerModel({ models, activeModelId, target, ramGb: hardware?.totalRamGb ?? null, snapshot, vision, document });
  const look = open && found.kind !== "ready";

  useEffect(() => {
    if (look) void refresh();
  }, [look, refresh]);

  useEffect(() => {
    // At the end of a chat the choices would open below the edge of the window. What they say can
    // get longer once the models are known.
    if (open) panel.current?.scrollIntoView({ block: "nearest" });
  }, [open, found.kind]);

  if (!last) return null;
  // Few models can listen, and which ones is not known before they are loaded.
  const bigger = heard || (found.kind === "checking" && snapshotError) ? ({ kind: "none" } as const) : found;
  const w = t.wrongBigger;
  const blind = last.turn.images?.length ? imageBlock : null;
  const { check } = last;
  const where = check?.path ? "file" : check?.passages ? "passages" : "self";

  const choices = [
    check
      ? {
          title: t.wrongCheck.title,
          note: `${t.wrongCheck.why} ${t.wrongCheck[where]}`,
          icon: FileSearch,
          off: where === "self",
          go: () => onChoose("check"),
        }
      : {
          ...t.wrongAgain,
          ...(blind ? { note: blind } : {}),
          icon: RefreshCw,
          off: blind !== null,
          go: () => onChoose("again"),
        },
    ...(document ? [{ ...t.wrongWithout, icon: FileX, off: false, go: () => onChoose("without") }] : []),
    {
      title: bigger.kind === "get" ? w.getTitle : w.title,
      note: bigger.kind === "ready" ? w.note(bigger.model.displayName) : bigger.kind === "get" ? w.get(bigger.name) : w[bigger.kind],
      icon: Layers,
      off: bigger.kind !== "ready" && bigger.kind !== "get",
      go: () => (bigger.kind === "ready" ? onChoose("bigger", bigger.model) : setActiveTab("models")),
    },
    { ...t.wrongNew, icon: MessageSquarePlus, off: false, go: () => onChoose("new") },
  ];

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        className={`ml-auto px-2.5 py-1 min-h-8 rounded-[4px] border border-line hover:bg-line text-[12.5px] flex items-center gap-1.5 cursor-pointer ${
          open ? "bg-line text-fg" : "text-muted hover:text-fg"
        }`}
      >
        <Frown className="w-3.5 h-3.5" strokeWidth={1.6} />
        {t.wrong}
      </button>
      {open && (
        <div
          ref={panel}
          role="group"
          aria-label={t.wrong}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            setOpen(false);
            button.current?.focus();
          }}
          className={`basis-full grid gap-2 pt-1.5 scroll-mb-4 ${choices.length > 3 ? "@[620px]:grid-cols-2" : "@[620px]:grid-cols-3"}`}
        >
          {choices.map(({ title, note, icon: Icon, off, go }) => (
            <button
              key={title}
              type="button"
              disabled={off || disabled}
              onClick={() => {
                setOpen(false);
                go();
              }}
              className="flex flex-col items-start gap-1 text-left rounded-[6px] border border-line bg-canvas hover:bg-raised px-3 py-2.5 cursor-pointer disabled:opacity-55 disabled:hover:bg-canvas disabled:cursor-not-allowed"
            >
              <span className="flex items-center gap-1.5 text-[13.5px] font-semibold">
                <Icon className="w-4 h-4 shrink-0 text-brand" strokeWidth={1.6} />
                {title}
              </span>
              <span className="text-[12.5px] text-muted break-keep">{note}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
