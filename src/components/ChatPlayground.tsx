import { Image as ImageIcon, Mic, Send, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { imageToDataUrl } from "../lib/image";
import { useStudioStore } from "../stores/useStudioStore";

/**
 * Some models emit <think>...</think> inline instead of `reasoning_content`.
 * Returns the reasoning part separately; an unclosed tag means "still thinking".
 */
export function splitThink(content: string): { think: string; answer: string } {
  const open = content.indexOf("<think>");
  if (open === -1) {
    const closeOnly = content.indexOf("</think>");
    if (closeOnly === -1) return { think: "", answer: content };
    return {
      think: content.slice(0, closeOnly).trim(),
      answer: content.slice(closeOnly + 8).trim(),
    };
  }
  const before = content.slice(0, open);
  const rest = content.slice(open + 7);
  const close = rest.indexOf("</think>");
  if (close === -1) return { think: rest.trim(), answer: before.trim() };
  return {
    think: rest.slice(0, close).trim(),
    answer: (before + rest.slice(close + 8)).trim(),
  };
}

interface Attachment {
  name: string;
  dataUrl: string;
}

export function ChatPlayground() {
  const { turns, isStreaming, sendPrompt, stopStreaming, backendMode, appendLog, setSetupOpen } =
    useStudioStore();
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [hasAudio, setHasAudio] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const live = backendMode === "live";

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [turns]);

  async function handleFiles(files: FileList | null) {
    if (!files) return;
    for (const file of Array.from(files).slice(0, 4)) {
      try {
        const dataUrl = await imageToDataUrl(file);
        setAttachments((prev) => [...prev, { name: file.name, dataUrl }].slice(0, 4));
        appendLog(
          "attachment",
          `${file.name} -> Base64 Data URL (${Math.round(dataUrl.length / 1024)} KB, max side 1280px)`,
        );
      } catch (err) {
        appendLog("attachment", `Cannot read ${file.name}: ${String(err)}`);
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  async function handleSend() {
    if (!input.trim() || isStreaming) return;
    const text = input;
    const images = attachments.map((a) => a.dataUrl);
    const aud = hasAudio;
    setInput("");
    setAttachments([]);
    setHasAudio(false);
    await sendPrompt(text, { images, hasAudio: aud });
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
        {turns.length === 0 && (
          <div className="h-full flex items-center justify-center text-center text-[#8B92A5] text-[12.5px]">
            <div className="max-w-[420px] space-y-2">
              <div className="text-[#E5E7EB] font-medium">New session</div>
              <div>
                Select a model on the left and send a prompt. Replies stream through the Rust
                orchestrator ({live ? "live runtime" : "mock simulator"}).
              </div>
              {live && (
                <button
                  onClick={() => setSetupOpen(true)}
                  className="mt-1 px-2.5 py-1 rounded-[4px] border border-[#232734] bg-[#181B23] hover:bg-[#232734] text-[#E5E7EB] text-[12px] cursor-pointer"
                >
                  Runtime Setup
                </button>
              )}
            </div>
          </div>
        )}

        {turns.map((turn) => {
          const split = turn.role === "assistant" ? splitThink(turn.content) : null;
          const reasoning = [turn.reasoning, split?.think].filter(Boolean).join("\n").trim();
          const answer = split ? split.answer : turn.content;
          const last = turn.id === turns[turns.length - 1]?.id;

          return (
            <div
              key={turn.id}
              className={`rounded-[6px] border border-[#232734] px-3.5 py-3 ${
                turn.role === "user"
                  ? "bg-[#181B23] border-l-[3px] border-l-[#E31837]"
                  : "bg-[#12141A]"
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-[#8B92A5] mb-1.5">
                <span
                  className={
                    turn.role === "assistant" ? "text-[#34D399] font-medium" : "text-[#E5E7EB]"
                  }
                >
                  {turn.role === "user"
                    ? `USER${turn.attachmentLabel ? ` · ${turn.attachmentLabel}` : ""}`
                    : `ASSISTANT · ${turn.engineBadge ?? "Mock"}`}
                </span>
                {turn.role === "assistant" && turn.ttftMs !== undefined && (
                  <span>
                    TTFT {turn.ttftMs}ms · {turn.decodeTps ?? 0} tok/s
                  </span>
                )}
              </div>

              {reasoning && (
                <details
                  open={isStreaming && last && !answer}
                  className="mb-2 border border-[#232734] rounded-[4px] bg-[#0C0D10] px-2.5 py-1.5 text-[12px] text-[#8B92A5]"
                >
                  <summary className="cursor-pointer select-none font-medium">
                    Reasoning Trace (&lt;think&gt;)
                  </summary>
                  <pre className="mt-1.5 whitespace-pre-wrap font-mono-tabular text-[11.5px]">
                    {reasoning}
                  </pre>
                </details>
              )}

              {turn.error ? (
                <div className="text-[12.5px] text-[#FBBF24] whitespace-pre-wrap break-words">
                  {turn.error.replace(/^[A-Z_]+: /, "")}
                  {turn.error.startsWith("RUNTIME_MISSING") && (
                    <button
                      onClick={() => setSetupOpen(true)}
                      className="ml-2 underline text-[#38BDF8] cursor-pointer"
                    >
                      Open Runtime Setup
                    </button>
                  )}
                </div>
              ) : turn.role === "user" ? (
                <div className="whitespace-pre-wrap text-[13px] text-[#E5E7EB] leading-relaxed">
                  {turn.content}
                </div>
              ) : answer ? (
                <div className="md text-[13px] text-[#E5E7EB] leading-relaxed">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
                  >
                    {answer}
                  </ReactMarkdown>
                </div>
              ) : (
                <div className="text-[13px] text-[#8B92A5]">{isStreaming && last ? "..." : ""}</div>
              )}
            </div>
          );
        })}
      </div>

      <div className="px-4 py-2.5 border-t border-[#232734] bg-[#12141A]">
        <div className="border border-[#343A4D] rounded-[6px] bg-[#0C0D10] p-2.5 space-y-2">
          {(attachments.length > 0 || hasAudio) && (
            <div className="flex flex-wrap gap-2 text-[11.5px] font-mono-tabular">
              {attachments.map((a, i) => (
                <span
                  key={`${a.name}-${i}`}
                  className="pl-2 pr-1 py-0.5 rounded bg-[#181B23] border border-[#232734] text-[#38BDF8] flex items-center gap-1.5"
                >
                  <img src={a.dataUrl} alt="" className="w-4 h-4 object-cover rounded-[2px]" />
                  {a.name}
                  <button
                    type="button"
                    title="Remove"
                    onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                    className="text-[#8B92A5] hover:text-[#E5E7EB] cursor-pointer"
                  >
                    <X className="w-3 h-3" strokeWidth={1.8} />
                  </button>
                </span>
              ))}
              {hasAudio && (
                <span className="px-2 py-0.5 rounded bg-[#181B23] border border-[#232734] text-[#34D399]">
                  Attached: mic_16k.wav (Whisper STT, mock)
                </span>
              )}
            </div>
          )}

          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="Enter prompt (Enter to send, Shift+Enter for a new line)..."
            className="w-full bg-transparent outline-none resize-none text-[13px] text-[#E5E7EB] placeholder:text-[#8B92A5]/60"
          />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => void handleFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className={`px-2.5 py-1 rounded-[4px] border text-[11.5px] flex items-center gap-1.5 cursor-pointer ${
                  attachments.length
                    ? "border-[#38BDF8] bg-[#38BDF8]/10 text-[#E5E7EB]"
                    : "border-[#232734] bg-[#181B23] text-[#8B92A5] hover:text-[#E5E7EB]"
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" strokeWidth={1.6} />
                Image (Base64)
              </button>
              <button
                type="button"
                disabled={live}
                title={live ? "Whisper STT pipeline arrives in M3" : "Mock-only toggle"}
                onClick={() => setHasAudio((v) => !v)}
                className={`px-2.5 py-1 rounded-[4px] border text-[11.5px] flex items-center gap-1.5 ${
                  live ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
                } ${
                  hasAudio
                    ? "border-[#34D399] bg-[#34D399]/10 text-[#E5E7EB]"
                    : "border-[#232734] bg-[#181B23] text-[#8B92A5] hover:text-[#E5E7EB]"
                }`}
              >
                <Mic className="w-3.5 h-3.5" strokeWidth={1.6} />
                Voice STT
              </button>
            </div>

            {isStreaming ? (
              <button
                type="button"
                onClick={() => void stopStreaming()}
                className="px-3 py-1 rounded-[4px] border border-[#E31837] text-[#E5E7EB] hover:bg-[#E31837]/15 text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" strokeWidth={1.6} />
                Stop
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim()}
                onClick={() => void handleSend()}
                className="px-3 py-1 rounded-[4px] bg-[#E31837] hover:bg-[#c91530] disabled:opacity-45 text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" strokeWidth={1.6} />
                Execute
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
