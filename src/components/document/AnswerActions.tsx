import { Check, Copy, Download, Mail } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { ChatText } from "../../lib/chatText";
import { withoutCitations } from "../../lib/document";
import { filesOf } from "../../lib/library";
import { fileNameFor, toBlocks, toMailHtml, toPlainText } from "../../lib/richText";
import { documentSaveWord } from "../../lib/tauri";
import { useStudioStore } from "../../stores/useStudioStore";
import type { AnswerSources } from "../../types/studio";

type Action = "copy" | "mail" | "word";

/** Under a finished reply: take it along to a mail or a Word file. */
export function AnswerActions({
  t,
  answer,
  sources,
  question,
  children,
}: {
  t: ChatText;
  answer: string;
  sources?: AnswerSources;
  question: string;
  children?: ReactNode;
}) {
  const [done, setDone] = useState<Action | null>(null);
  const [failed, setFailed] = useState<Action | null>(null);
  /** The dialog for the Word file is open. */
  const busy = useRef(false);
  const simple = useStudioStore((s) => s.uiMode) === "beginner";
  const appendLog = useStudioStore((s) => s.appendLog);
  const text = sources ? withoutCitations(answer) : answer;

  const run = async (action: Action, work: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setDone(null);
    setFailed(null);
    try {
      if ((await work()) !== null) setDone(action);
    } catch (err) {
      setFailed(action);
      appendLog("export", `${action} failed: ${String(err)}`);
    } finally {
      busy.current = false;
    }
  };

  const copy = () =>
    // The workbench keeps the Markdown; in easy mode its asterisks would only be in the way.
    navigator.clipboard.writeText(simple ? toPlainText(toBlocks(text)) : text);

  const mail = () => {
    const blocks = toBlocks(text);
    const part = (type: string, value: string) => new Blob([value], { type });
    return navigator.clipboard.write([
      new ClipboardItem({ "text/html": part("text/html", toMailHtml(blocks)), "text/plain": part("text/plain", toPlainText(blocks)) }),
    ]);
  };

  const word = () => {
    const blocks = toBlocks(text);
    const parts = [...new Set(sources?.passages.map((p) => p.head).filter(Boolean))].join(", ");
    const note = sources?.basis === "cited" ? t.saveWordSource(sources.library ? filesOf(sources.passages).map((f) => f.name).join(", ") : sources.name, parts) : null;
    return documentSaveWord(fileNameFor(blocks, question), blocks, note);
  };

  const buttons = [
    { action: "copy" as const, label: t.copy, after: t.copied, icon: Copy, work: copy },
    { action: "mail" as const, label: t.copyMail, after: t.copied, icon: Mail, work: mail, title: t.copyMailTitle },
    { action: "word" as const, label: t.saveWord, after: t.saveWordDone, icon: Download, work: word },
  ];
  return (
    <div className="mt-3 pt-3 border-t border-line flex flex-wrap items-center gap-1.5" onBlur={() => setDone(null)}>
      {buttons.map(({ action, label, after, icon, work, title }) => {
        const Icon = done === action ? Check : icon;
        return (
          <button
            key={action}
            type="button"
            title={title}
            onClick={() => void run(action, work)}
            className="px-2.5 py-1 min-h-8 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[12.5px] flex items-center gap-1.5 cursor-pointer"
          >
            <Icon className="w-3.5 h-3.5" strokeWidth={1.6} />
            {done === action ? after : label}
          </button>
        );
      })}
      {failed && (
        <span role="alert" className="text-[12.5px] text-warn">
          {failed === "word" ? t.saveWordFailed : t.copyFailed}
        </span>
      )}
      {children}
    </div>
  );
}
