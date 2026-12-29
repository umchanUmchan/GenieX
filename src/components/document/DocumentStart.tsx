import { FileText, Mail, Search } from "lucide-react";
import type { ChatText } from "../../lib/chatText";

/** Empty chat with a document: what can be done with it. */
export function DocumentStart({
  t,
  disabled,
  onSend,
  onWrite,
}: {
  t: ChatText;
  disabled: boolean;
  onSend: (prompt: string) => void;
  /** Puts text in the box for the user to go on with. */
  onWrite: (text: string) => void;
}) {
  const { summary, ask, write } = t.documentCards;
  const cards = [
    { ...summary, icon: FileText, go: () => onSend(summary.prompt), off: disabled },
    { ...ask, icon: Search, go: () => onWrite(""), off: false },
    { ...write, icon: Mail, go: () => onWrite(write.prompt), off: false },
  ];
  return (
    <div className="min-h-full grid place-items-center">
      <div className="w-full max-w-[780px] space-y-4">
        <h1 className="text-[20px] font-semibold">{t.documentWhat}</h1>
        <div className="grid gap-3 @[620px]:grid-cols-3">
          {cards.map(({ title, note, icon: Icon, go, off }) => (
            <button
              key={title}
              type="button"
              disabled={off}
              onClick={go}
              className="text-left rounded-[8px] border border-line bg-pane hover:bg-raised p-4 space-y-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Icon className="w-4.5 h-4.5 text-brand" strokeWidth={1.6} />
              <div className="text-[14.5px] font-semibold">{title}</div>
              <div className="text-[13px] text-muted">{note}</div>
            </button>
          ))}
        </div>
        <p className="text-[13px] text-muted">{t.documentDrop}</p>
      </div>
    </div>
  );
}
