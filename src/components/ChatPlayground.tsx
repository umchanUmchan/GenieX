import { FileAudio, FileText, FolderSearch, Image as ImageIcon, Mic, Monitor, Send, Square, X } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import { blobToWav16k, MicRecorder } from "../lib/audio";
import { attachmentLabel, formatSeconds, imageBlockReason, routeAudio } from "../lib/audioRouter";
import { aboutOther, lastQuestion } from "../lib/askAgain";
import { attachmentLabelText, chatErrorText, modelTitle } from "../lib/beginner";
import { chatText } from "../lib/chatText";
import { DOCUMENT_FILE, isAboutDocuments, linkCitations, withoutCitations } from "../lib/document";
import { imageToDataUrl } from "../lib/image";
import { REMARK_PLUGINS } from "../lib/markdown";
import { lastReply, questionOf, turnViews } from "../lib/replies";
import { questionMeant } from "../lib/whichFile";
import { toBlocks, toPlainText } from "../lib/richText";
import { captureScreen, documentOpen, sttTranscribe } from "../lib/tauri";
import { useLibraryStatus, useLibraryStore } from "../stores/useLibraryStore";
import { useStudioStore } from "../stores/useStudioStore";
import type { ChatTurn, LibraryFile, ModelCatalogEntry, Screenshot } from "../types/studio";
import { AskAgain, type AgainChoice } from "./AskAgain";
import { AnswerActions } from "./document/AnswerActions";
import { BeginnerGuide } from "./beginner/BeginnerGuide";
import { useBeginnerText } from "./beginner/useBeginnerText";
import { useSetupStage } from "./beginner/useSetupStage";
import { ComposerDocument } from "./document/ComposerDocument";
import { DocumentStart } from "./document/DocumentStart";
import { ErrorBoundary } from "./ErrorBoundary";
import { SourceChoice, SourceNotes, SourceNumber, SourcePanel } from "./document/Sources";
import { useAttachDocument } from "./document/useAttachDocument";
import { ComposerLibrary, LibraryStart } from "./library/ComposerLibrary";
import { ScreenCaptureOverlay } from "./ScreenCaptureOverlay";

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

interface AudioAttachment {
  name: string;
  seconds: number;
  route: "native" | "stt";
  /** 16 kHz mono WAV Data URL; only sent for the native route. */
  dataUrl: string;
}

const MAX_IMAGES = 4;
const AUDIO_EXT = /\.(wav|mp3|flac)$/i;

/** A link in a reply never navigates the app window: it only copies its address. */
function CopyLink({ href, children }: { href: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const t = chatText(useStudioStore((s) => s.uiMode), useStudioStore((s) => s.language));
  return (
    <button
      type="button"
      title={`${t.copyLink}: ${href}`}
      onClick={() => void navigator.clipboard.writeText(href).then(() => setCopied(true), () => {})}
      className="underline text-ok cursor-pointer"
    >
      {children}
      {copied && t.linkCopied}
    </button>
  );
}

/** A passage number of the reply, or a link. */
function ReplyLink({ href, children }: { href: string; children?: ReactNode }) {
  const choice = useContext(SourceChoice);
  const n = choice && Number(href.match(/^#source-(\d+)$/)?.[1]);
  if (!choice || !n) return <CopyLink href={href}>{children}</CopyLink>;
  return <SourceNumber n={n} active={choice.selected === n} title={choice.title} onClick={() => choice.select(n)} />;
}

// Model output is untrusted: an image URL would be fetched on render and can carry data out.
const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) => <ReplyLink href={href ?? ""}>{children}</ReplyLink>,
  img: ({ src, alt }) => (
    <span className="text-muted break-all">
      [image: {alt} {typeof src === "string" ? src : ""}]
    </span>
  ),
};

/** The box around a turn. An answer that was asked for again is folded into one line. */
function TurnBox({ folded, className, children }: { folded: string | null; className: string; children: ReactNode }) {
  if (folded === null) return <div className={`px-3.5 py-3 ${className}`}>{children}</div>;
  return (
    <details className={`px-3.5 py-2 ${className}`}>
      <summary className="cursor-pointer select-none text-[12.5px] text-muted truncate">{folded}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

export function ChatPlayground() {
  const {
    turns,
    isStreaming,
    sendPrompt,
    askAgain,
    selectModel,
    newSession,
    stopStreaming,
    backendMode,
    appendLog,
    setSetupOpen,
    caps,
    stt,
    refreshStt,
    activeTab,
    activeSessionId,
    uiMode,
    language,
    setActiveTab,
    document: doc,
    setDocument,
    library,
    setLibrary,
  } = useStudioStore();
  const simple = uiMode === "beginner";
  const t = chatText(uiMode, language);
  const bt = useBeginnerText();
  const stage = useSetupStage();
  const openSetup = () => (simple ? setActiveTab("settings") : setSetupOpen(true));
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [audio, setAudio] = useState<AudioAttachment | null>(null);
  const [hasAudio, setHasAudio] = useState(false); // mock mode only
  const [busy, setBusy] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [notice, setNoticeText] = useState<string | null>(null);
  /** The notice can be solved in the setup screen, so offer the way there. */
  const [setupHint, setSetupHint] = useState(false);
  /** The chat the notice belongs to. */
  const noticeChat = useRef<string | null>(null);
  const setNotice = (text: string | null) => {
    noticeChat.current = useStudioStore.getState().activeSessionId;
    setNoticeText(text);
    setSetupHint(false);
  };
  const [shot, setShot] = useState<Screenshot | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const audioFileRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MicRecorder | null>(null);
  const micStartingRef = useRef(false);
  /** Follow the stream only while the view is at (or near) the bottom. */
  const stickRef = useRef(true);
  const live = backendMode === "live";
  const imageReason = live ? imageBlockReason(caps) : null;
  const imageBlock =
    imageReason && simple ? bt.imageBlocked : imageReason;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const attach = useAttachDocument(t);
  /** The document was taken off on purpose, so do not offer to attach it again. */
  const [tookOff, setTookOff] = useState(false);
  /** The reply whose sources are shown beside the chat, and the number picked in it. */
  const [shown, setShown] = useState<{ turnId: string; n: number } | null>(null);
  /** Closing the sources keeps them closed for the replies that follow. */
  const wantSources = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastTurn = turns[turns.length - 1];
  const reply = lastReply(turns, isStreaming);
  const views = turnViews(turns, isStreaming);
  const askedDocument = isAboutDocuments(questionOf(turns, turns.length)?.attachmentLabel);
  const libraryStatus = useLibraryStatus(library && activeTab === "chat");
  const shownTurn = shown && turns.find((x) => x.id === shown.turnId && x.sources);

  const showSource = (turnId: string, n: number) => {
    wantSources.current = true;
    setShown({ turnId, n });
  };

  const cancelRead = attach.cancel;
  const cancelReadRef = useRef(cancelRead);
  cancelReadRef.current = cancelRead;
  useEffect(() => {
    cancelReadRef.current();
    setTookOff(false);
    if (noticeChat.current !== activeSessionId) setNotice(null);
  }, [activeSessionId]);

  useEffect(() => {
    if (doc) setNoticeText((text) => (text === t.wrongAttach.document ? null : text));
  }, [doc, t]);

  // The sources of a new reply (or of the chat just opened) come up by themselves where they do
  // not cover the chat.
  const sourced = reply?.sources?.passages.length && (reply.sources.library || reply.sources.basis !== "missing") ? reply.id : null;
  useEffect(() => {
    const wide = (rootRef.current?.clientWidth ?? 0) >= 760;
    setShown(sourced && wide && wantSources.current ? { turnId: sourced, n: 1 } : null);
  }, [sourced]);

  useLayoutEffect(() => {
    stickRef.current = true;
  }, [activeSessionId]);

  // A layout effect, so the scroll event of new content never sees the old position.
  useLayoutEffect(() => {
    if (scrollRef.current && stickRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    // The box below grows and shrinks with the document in it, and the buttons under a reply come
    // only once it is complete.
  }, [turns, isStreaming, activeTab, doc, library, attach.reading, attach.problem]);

  // This view stays mounted while hidden: refresh on return, and turn the mic off on leaving
  // (its Stop button is out of sight).
  useEffect(() => {
    if (activeTab === "chat") {
      void refreshStt();
      return;
    }
    recorderRef.current?.cancel();
    setRecording(false);
  }, [activeTab, refreshStt]);

  useEffect(() => () => recorderRef.current?.cancel(), []);

  function addImage(name: string, dataUrl: string) {
    setAttachments((prev) => [...prev, { name, dataUrl }].slice(0, MAX_IMAGES));
    appendLog(
      "attachment",
      `${name} -> Base64 Data URL (${Math.round(dataUrl.length / 1024)} KB)`,
    );
  }

  async function handleImageFiles(files: File[]) {
    if (imageBlock) {
      setNotice(imageBlock);
      return;
    }
    setNotice(attachments.length + files.length > MAX_IMAGES ? t.imageLimit(MAX_IMAGES) : null);
    for (const file of files.slice(0, MAX_IMAGES)) {
      try {
        addImage(file.name || "pasted-image", await imageToDataUrl(file));
      } catch (err) {
        appendLog("attachment", `Cannot read ${file.name}: ${String(err)}`);
        setNotice(t.cannotRead(file.name));
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  }

  /** Mic recordings and audio files take the same path: normalize, then route. */
  async function attachAudio(blob: Blob, name: string) {
    setNotice(null);
    setBusy(t.decoding);
    try {
      const prepared = await blobToWav16k(blob);
      const route = routeAudio(caps, stt);
      if (route.kind === "blocked") {
        setNotice(simple ? bt.voiceNeeded : route.reason);
        setSetupHint(true);
        appendLog("audio_router", `blocked: ${route.reason}`);
        return;
      }
      if (route.kind === "native") {
        setAudio({ name, seconds: prepared.seconds, route: "native", dataUrl: prepared.dataUrl });
        appendLog("audio_router", `${name}: ${formatSeconds(prepared.seconds)} -> ${route.label}`);
        return;
      }
      setBusy(t.transcribing);
      const text = await sttTranscribe(prepared.dataUrl);
      setAudio({ name, seconds: prepared.seconds, route: "stt", dataUrl: "" });
      setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text));
      appendLog("audio_router", `${name}: ${formatSeconds(prepared.seconds)} -> ${route.label}, ${text.length} chars`);
    } catch (err) {
      const message = String(err).replace(/^Error: /, "");
      setNotice(message);
      appendLog("audio_router", `failed: ${message}`);
    } finally {
      setBusy(null);
    }
  }

  async function toggleRecording() {
    if (recording) {
      setRecording(false);
      try {
        const blob = await recorderRef.current!.stop();
        await attachAudio(blob, t.micName);
      } catch (err) {
        setNotice(String(err).replace(/^Error: /, ""));
      }
      return;
    }
    // A second click while the device is opening would orphan the first stream (mic stays on).
    if (micStartingRef.current) return;
    micStartingRef.current = true;
    setNotice(null);
    try {
      const recorder = new MicRecorder();
      recorderRef.current = recorder;
      await recorder.start();
      // The tab may have been left while the device was opening.
      if (useStudioStore.getState().activeTab === "chat") setRecording(true);
      else recorder.cancel();
    } catch (err) {
      recorderRef.current = null;
      const name = err instanceof DOMException ? err.name : "";
      setNotice(
        name === "NotAllowedError"
          ? t.micDenied
          : name === "NotFoundError"
            ? t.micNone
            : t.micFailed(String(err).replace(/^Error: /, "")),
      );
    } finally {
      micStartingRef.current = false;
    }
  }

  async function startScreenCapture() {
    if (imageBlock) {
      setNotice(imageBlock);
      return;
    }
    setNotice(null);
    setBusy(t.capturing);
    try {
      setShot(await captureScreen());
    } catch (err) {
      setNotice(t.captureFailed(String(err).replace(/^Error: /, "")));
    } finally {
      setBusy(null);
    }
  }

  function handleDropped(files: File[]) {
    const images = files.filter((f) => f.type.startsWith("image/"));
    const audios = files.filter((f) => f.type.startsWith("audio/") || AUDIO_EXT.test(f.name));
    if (images.length) void handleImageFiles(images);
    if (audios[0]) void attachAudio(audios[0], audios[0].name);
    const documents = files.filter((f) => DOCUMENT_FILE.test(f.name));
    if (documents[0]) void attach.read(documents[0]);
    if (documents.length > 1) setNotice(t.documentOnly);
    if (!images.length && !audios.length && !documents.length && files.length) {
      setNotice(t.dropWrong);
    }
  }

  const tool = simple ? "text-[13px] min-h-8" : "text-[11.5px]";
  const canSend =
    // Without a model the beginner screen shows what to do instead of a failed reply.
    !(simple && stage !== "ready") &&
    !isStreaming &&
    !busy &&
    !recording &&
    // The question is about the document that is still being read.
    !attach.reading &&
    (input.trim().length > 0 || attachments.length > 0 || audio?.route === "native");

  // Without a model the guide comes first: it says how to get one.
  const canStart = turns.length === 0 && (!simple || stage === "ready");
  const startWithDocument = canStart && doc !== null;
  const startWithLibrary = canStart && library;

  async function handleSend() {
    if (!canSend) return;
    const defaultPrompt =
      audio?.route === "native" ? t.askAudio : t.askImage;
    const text = input.trim() || defaultPrompt;
    const images = attachments.map((a) => a.dataUrl);
    const audios = audio?.route === "native" ? [audio.dataUrl] : [];
    const label = attachmentLabel({
      images: images.length,
      audio: audio ? { route: audio.route, seconds: audio.seconds } : null,
    });
    const mockAudio = hasAudio;
    setInput("");
    setAttachments([]);
    setAudio(null);
    setHasAudio(false);
    setNotice(null);
    stickRef.current = true;
    await sendPrompt(text, { images, audios, attachmentLabel: label, hasAudio: mockAudio });
  }

  async function handleAgain(choice: AgainChoice, bigger?: ModelCatalogEntry) {
    const noDocument = choice === "without";
    const last = lastQuestion(noDocument ? aboutOther(turns, null) : turns, imageReason !== null);
    if (!last) return;
    setNotice(null);
    if (choice === "check") {
      const path = last.check?.path;
      if (path) await documentOpen(path).catch(() => setNotice(t.sourceOpenFailed));
      else if (reply) showSource(reply.id, 1);
      return;
    }
    // Taken off on purpose, as with its own button.
    if (noDocument) setTookOff(true);
    const attached = () => {
      const now = useStudioStore.getState().document;
      return now?.name === last.document?.name ? now : null;
    };
    if (last.document?.path && !attached()) {
      await attach.read({ name: last.document.name, path: last.document.path });
      // Something else was asked or opened while the file was being read.
      if (useStudioStore.getState().turns !== turns) return;
    }
    const about = last.document && attached();
    const lost = last.document && !about ? "document" : last.lost;
    if (choice !== "new" && !lost) {
      stickRef.current = true;
      const before = useStudioStore.getState();
      const back = await askAgain(bigger, noDocument ? "nothing" : undefined);
      if (back) setNotice(t.wrongModelBack[back](modelTitle(before.models, before.activeModelId)));
      return;
    }

    // The question goes into the box, to be completed or worded differently before it is sent.
    if (bigger) selectModel(bigger);
    if (noDocument) {
      setDocument(null);
      setLibrary(false);
    }
    if (choice === "new") {
      newSession();
      if (about) setDocument(about);
      if (last.library) setLibrary(true);
    }
    // "어느 파일에 있어?" means nothing in a new chat.
    const meant = choice === "new" && (last.library || last.document) ? questionMeant(last.turn.content, turns.slice(0, last.at), !last.library) : -1;
    setInput((draft) => [(turns[meant] ?? last.turn).content, draft].filter((s) => s.trim()).join("\n"));
    if (!imageBlock) {
      const pictures = last.images.map((dataUrl, i) => ({ name: `${t.image} ${i + 1}`, dataUrl }));
      setAttachments((prev) => [...pictures, ...prev].slice(0, MAX_IMAGES));
    }
    const recording = last.turn.audios?.[0];
    if (recording && caps?.audio) {
      const seconds = Number(last.turn.attachmentLabel?.match(/AUDIO ([\d.]+) s/)?.[1] ?? 0);
      setAudio({ name: t.micName, seconds, route: "native", dataUrl: recording });
    }
    setNotice(lost ? t.wrongAttach[lost] : last.images.length ? imageBlock : null);
    inputRef.current?.focus();
  }

  const reword = (question: string) => {
    setInput((draft) => (draft.trim() ? draft : question));
    inputRef.current?.focus();
  };

  async function toggleLibrary() {
    if (library) {
      setLibrary(false);
      return;
    }
    await useLibraryStore.getState().refresh();
    // Without a folder the page comes first: it says what this is.
    if (useLibraryStore.getState().status?.folders.length) setLibrary(true);
    else setActiveTab("library");
  }

  /** The question of a reply once more, about one of the files in "내 문서". */
  async function handleOnly(turn: ChatTurn, file: LibraryFile) {
    // A reply that only names the file of an earlier answer stands for that answer.
    const claim = turn.sources?.claim;
    const answer = claim === undefined ? turn : turns.slice(0, turns.indexOf(turn)).filter((x) => x.content === claim).pop();
    const own = answer && questionOf(turns, turns.indexOf(answer));
    if (!own) return;
    const question = turns[questionMeant(own.content, turns.slice(0, turns.indexOf(own)))] ?? own;
    setNotice(null);
    await attach.read({ name: file.name, path: file.path });
    const now = useStudioStore.getState();
    // It could not be read, or something else was asked or opened meanwhile.
    if (now.document?.path !== file.path || now.turns !== turns) return;
    if (question !== questionOf(turns, turns.length)) {
      reword(question.content);
      return;
    }
    stickRef.current = true;
    await askAgain(undefined, "document");
  }

  return (
    <div
      ref={rootRef}
      className="@container flex-1 min-h-0 flex relative"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleDropped(Array.from(e.dataTransfer.files));
      }}
    >
      {dragOver && (
        <div className="absolute inset-0 z-10 border border-dashed border-npu bg-npu/5 flex items-center justify-center text-[12.5px] text-fg pointer-events-none">
          {t.dropHint}
        </div>
      )}
      {shot && (
        <ScreenCaptureOverlay
          shot={shot}
          onCancel={() => setShot(null)}
          onPick={(dataUrl, label) => {
            if (attachments.length >= MAX_IMAGES) setNotice(t.imageLimit(MAX_IMAGES));
            addImage(label, dataUrl);
            setShot(null);
          }}
        />
      )}
      <div className="@container flex-1 min-w-0 min-h-0 flex flex-col">
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5"
        >
          {startWithDocument && (
            <DocumentStart
              t={t}
              disabled={isStreaming || busy !== null || recording || attach.reading !== null}
              onSend={(text) => void sendPrompt(text)}
              onWrite={(text) => {
                if (text) setInput(text);
                inputRef.current?.focus();
              }}
            />
          )}
          {startWithLibrary && <LibraryStart t={t} />}
          {turns.length === 0 && simple && !startWithDocument && !startWithLibrary && (
            <BeginnerGuide
              onExample={(text) => {
                setInput(text);
                inputRef.current?.focus();
              }}
            />
          )}
          {turns.length === 0 && !simple && !startWithDocument && !startWithLibrary && (
            <div className="h-full flex items-center justify-center text-center text-muted text-[12.5px]">
              <div className="max-w-[420px] space-y-2">
                <div className="text-fg font-medium">New session</div>
                <div>
                  Pick a model and send a prompt. Replies stream through the Rust
                  orchestrator ({live ? "live runtime" : "mock simulator"}).
                </div>
                {live && (
                  <button
                    onClick={() => setSetupOpen(true)}
                    className="mt-1 px-2.5 py-1 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[12px] cursor-pointer"
                  >
                    Runtime Setup
                  </button>
                )}
              </div>
            </div>
          )}

          {turns.map((turn, i) => {
            const split = turn.role === "assistant" ? splitThink(turn.content) : null;
            const reasoning = [turn.reasoning, split?.think].filter(Boolean).join("\n").trim();
            const answer = split ? split.answer : turn.content;
            const last = turn.id === lastTurn?.id;
            const sources = turn.sources;
            // Until the reply is complete its passage numbers lead nowhere.
            const markdown = sources
              ? linkCitations(answer, sources)
              : isAboutDocuments(questionOf(turns, i)?.attachmentLabel)
                ? withoutCitations(answer)
                : answer;
            const open = shownTurn?.id === turn.id;
            if (views[i] === "hidden") return null;
            const askable = turn.id === reply?.id && !isStreaming && !(simple && stage !== "ready");
            const waiting = busy !== null || recording || attach.reading !== null;
            const again = askable && !(turn.error && !answer) && (
              <AskAgain
                t={t}
                turns={turns}
                imageBlock={imageBlock}
                disabled={waiting}
                onChoose={(choice, bigger) => void handleAgain(choice, bigger)}
              />
            );

            return (
              <TurnBox
                key={turn.id}
                folded={
                  views[i] === "folded"
                    ? `${t.earlierReply}: ${toPlainText(toBlocks(withoutCitations(answer.slice(0, 200)))).replace(/\s+/g, " ")}`
                    : null
                }
                className={`rounded-[6px] border border-line ${
                  turn.role === "user"
                    ? "bg-raised border-l-[3px] border-l-brand"
                    : "bg-pane"
                }`}
              >
                <div className={`flex items-center justify-between gap-2 text-muted mb-1.5 ${simple ? "text-[12.5px]" : "text-[11px] font-mono-tabular"}`}>
                  <span
                    className={
                      turn.role === "assistant" ? "text-ok font-medium" : "text-fg"
                    }
                  >
                    {simple
                      ? turn.role === "user"
                        ? `${bt.me}${turn.attachmentLabel ? ` · ${attachmentLabelText(turn.attachmentLabel, bt)}` : ""}`
                        : "AI"
                      : turn.role === "user"
                      ? `USER${turn.attachmentLabel ? ` · ${turn.attachmentLabel}` : ""}`
                      : `ASSISTANT · ${turn.engineBadge ?? "Mock"}`}
                  </span>
                  {!simple && turn.role === "assistant" && turn.ttftMs !== undefined && (
                    <span>
                      TTFT {turn.ttftMs}ms · {turn.decodeTps ?? 0} tok/s
                    </span>
                  )}
                </div>

                {reasoning && (
                  <details
                    open={isStreaming && last && !answer}
                    className="mb-2 border border-line rounded-[4px] bg-canvas px-2.5 py-1.5 text-[12px] text-muted"
                  >
                    <summary className="cursor-pointer select-none font-medium">
                      {t.reasoning}
                    </summary>
                    <pre className="mt-1.5 whitespace-pre-wrap font-mono-tabular text-[11.5px]">
                      {reasoning}
                    </pre>
                  </details>
                )}

                {turn.role === "user" ? (
                  <div className={`whitespace-pre-wrap break-words ${simple ? "text-[14.5px]" : "text-[13px]"} text-fg leading-relaxed`}>
                    {turn.content}
                  </div>
                ) : answer ? (
                  <div className={`md break-words ${simple ? "text-[14.5px]" : "text-[13px]"} text-fg leading-relaxed`}>
                    <SourceChoice.Provider
                      value={
                        sources
                          ? { selected: open ? shown!.n : 0, title: t.sources, select: (n) => showSource(turn.id, n) }
                          : null
                      }
                    >
                      <ReactMarkdown
                        remarkPlugins={REMARK_PLUGINS}
                        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
                        components={MARKDOWN_COMPONENTS}
                      >
                        {markdown}
                      </ReactMarkdown>
                    </SourceChoice.Provider>
                  </div>
                ) : turn.error ? null : (
                  <div className="text-[13px] text-muted">{isStreaming && last ? t.waiting : ""}</div>
                )}

                {turn.looking && <div className="mt-2 text-[12.5px] text-muted">{t.lookingAtPicture}</div>}

                {sources && !turn.error && (
                  <SourceNotes
                    t={t}
                    sources={sources}
                    answer={answer}
                    open={open}
                    onOpen={() => showSource(turn.id, 1)}
                    without={
                      askable && askedDocument && sources.basis === "missing"
                        ? { disabled: waiting, ask: () => void handleAgain("without") }
                        : undefined
                    }
                    library={
                      askable && sources.library && sources.basis === "missing"
                        ? { reword: () => reword(questionOf(turns, i)?.content ?? ""), addFolder: () => setActiveTab("library") }
                        : undefined
                    }
                  />
                )}

                {turn.looped && <div className="mt-1.5 text-[12.5px] text-muted">{t.looped}</div>}
                {turn.truncated && <div className="mt-1.5 text-[12.5px] text-muted">{t.truncated}</div>}

                {turn.error && (
                  <div className="text-[12.5px] text-warn whitespace-pre-wrap break-words">
                    {simple ? chatErrorText(turn.error, bt) : turn.error.replace(/^[A-Z_]+: /, "")}
                    {!simple && turn.error.startsWith("RUNTIME_MISSING") && (
                      <button
                        onClick={() => setSetupOpen(true)}
                        className="ml-2 underline text-npu cursor-pointer"
                      >
                        Open Runtime Setup
                      </button>
                    )}
                  </div>
                )}

                {turn.role === "assistant" && answer && !(isStreaming && last) ? (
                  <AnswerActions t={t} answer={answer} sources={sources} question={questionOf(turns, i)?.content ?? ""}>
                    {again}
                  </AnswerActions>
                ) : (
                  again && <div className="mt-3 flex flex-wrap">{again}</div>
                )}
              </TurnBox>
            );
          })}
        </div>

        <div className="px-4 py-2.5 border-t border-line bg-pane">
          <div className="border border-line-strong rounded-[6px] bg-canvas p-2.5 space-y-2">
            <ComposerDocument
              t={t}
              attach={attach}
              past={isStreaming || tookOff || library || reply?.sources?.library ? undefined : reply?.sources}
              withMedia={attachments.length > 0 || audio?.route === "native"}
              onRemove={() => {
                setTookOff(true);
                setDocument(null);
              }}
            />
            {library && (
              <ComposerLibrary
                t={t}
                status={libraryStatus}
                withMedia={attachments.length > 0 || audio?.route === "native"}
                onRemove={() => setLibrary(false)}
              />
            )}
            {(attachments.length > 0 || audio || hasAudio) && (
              <div className="flex flex-wrap gap-2 text-[11.5px] font-mono-tabular">
                {attachments.map((a, i) => (
                  <span
                    key={`${a.name}-${i}`}
                    className="pl-2 pr-1 py-0.5 rounded bg-raised border border-line text-npu flex items-center gap-1.5"
                  >
                    <img src={a.dataUrl} alt="" className="w-4 h-4 object-cover rounded-[2px]" />
                    {a.name}
                    <button
                      type="button"
                      title={t.remove}
                      onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                      className="text-muted hover:text-fg cursor-pointer"
                    >
                      <X className="w-3 h-3" strokeWidth={1.8} />
                    </button>
                  </span>
                ))}
                {audio && (
                  <span className="pl-2 pr-1 py-0.5 rounded bg-raised border border-line text-ok flex items-center gap-1.5">
                    <FileAudio className="w-3 h-3" strokeWidth={1.6} />
                    {audio.name} · {formatSeconds(audio.seconds)} ·{" "}
                    {simple
                      ? audio.route === "native"
                        ? bt.audioAttached
                        : bt.audioAsText
                      : audio.route === "native"
                        ? "native input_audio"
                        : "STT-assisted (whisper.cpp)"}
                    <button
                      type="button"
                      title={t.remove}
                      onClick={() => setAudio(null)}
                      className="text-muted hover:text-fg cursor-pointer"
                    >
                      <X className="w-3 h-3" strokeWidth={1.8} />
                    </button>
                  </span>
                )}
                {hasAudio && (
                  <span className="px-2 py-0.5 rounded bg-raised border border-line text-ok">
                    Attached: mic_16k.wav (Whisper STT, mock)
                  </span>
                )}
              </div>
            )}

            {(notice || busy) && (
              <div
                className={`${simple ? "text-[13px]" : "text-[11.5px]"} leading-relaxed ${busy ? "text-npu" : "text-warn"}`}
                role="status"
              >
                {busy ?? notice}
                {!busy && setupHint && (
                  <button
                    onClick={openSetup}
                    className="ml-2 underline text-npu cursor-pointer"
                  >
                    {t.openSetup}
                  </button>
                )}
              </div>
            )}

            <textarea
              ref={inputRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files).filter(
                  (f) => f.type.startsWith("image/") || DOCUMENT_FILE.test(f.name),
                );
                if (files.length) {
                  e.preventDefault();
                  handleDropped(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={simple && stage !== "ready" ? bt.notReady : doc ? t.documentPlaceholder : library ? t.libraryPlaceholder : t.placeholder}
              className={`w-full bg-transparent outline-none resize-none ${simple ? "text-[14.5px]" : "text-[13px]"} text-fg placeholder:text-muted/60`}
            />

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(e) => void handleImageFiles(Array.from(e.target.files ?? []))}
                />
                <input
                  ref={audioFileRef}
                  type="file"
                  accept=".wav,.mp3,.flac,audio/wav,audio/mpeg,audio/flac"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void attachAudio(f, f.name);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={attach.reading !== null}
                  title={t.documentTitle}
                  onClick={() => void attach.pick()}
                  className={`px-2.5 py-1 rounded-[4px] border ${tool} flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    doc ? "border-npu bg-npu/10 text-fg" : "border-line bg-raised text-muted hover:text-fg"
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {t.document}
                </button>
                <button
                  type="button"
                  disabled={!live}
                  aria-pressed={library}
                  title={live ? t.libraryTitle : "My documents need the live runtime"}
                  onClick={() => void toggleLibrary()}
                  className={`px-2.5 py-1 rounded-[4px] border ${tool} flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    library ? "border-npu bg-npu/10 text-fg" : "border-line bg-raised text-muted hover:text-fg"
                  }`}
                >
                  <FolderSearch className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {t.library}
                </button>
                <button
                  type="button"
                  disabled={!!imageBlock}
                  title={imageBlock ?? t.imageTitle}
                  onClick={() => fileRef.current?.click()}
                  className={`px-2.5 py-1 rounded-[4px] border ${tool} flex items-center gap-1.5 ${
                    imageBlock ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
                  } ${
                    attachments.length
                      ? "border-npu bg-npu/10 text-fg"
                      : "border-line bg-raised text-muted hover:text-fg"
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {t.image}
                </button>
                <button
                  type="button"
                  disabled={!!imageBlock || !live || busy !== null}
                  title={
                    !live
                      ? "Screen capture needs the live runtime"
                      : (imageBlock ?? t.screenTitle)
                  }
                  onClick={() => void startScreenCapture()}
                  className={`px-2.5 py-1 rounded-[4px] border border-line bg-raised text-muted hover:text-fg ${tool} flex items-center gap-1.5 ${
                    imageBlock || !live ? "opacity-45 cursor-not-allowed" : "cursor-pointer"
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {t.screen}
                </button>
                {live ? (
                  <>
                    <button
                      type="button"
                      disabled={busy !== null}
                      title={t.audioTitle}
                      onClick={() => audioFileRef.current?.click()}
                      className={`px-2.5 py-1 rounded-[4px] border ${tool} flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        audio
                          ? "border-ok bg-ok/10 text-fg"
                          : "border-line bg-raised text-muted hover:text-fg"
                      }`}
                    >
                      <FileAudio className="w-3.5 h-3.5" strokeWidth={1.6} />
                      {t.audioFile}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      title={recording ? t.micStopTitle : t.micTitle}
                      onClick={() => void toggleRecording()}
                      className={`px-2.5 py-1 rounded-[4px] border ${tool} flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                        recording
                          ? "border-brand bg-brand/15 text-fg"
                          : "border-line bg-raised text-muted hover:text-fg"
                      }`}
                    >
                      {recording ? (
                        <Square className="w-3.5 h-3.5" strokeWidth={1.6} />
                      ) : (
                        <Mic className="w-3.5 h-3.5" strokeWidth={1.6} />
                      )}
                      {recording ? t.micStop : t.mic}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    title="Mock-only toggle"
                    onClick={() => setHasAudio((v) => !v)}
                    className={`px-2.5 py-1 rounded-[4px] border ${tool} flex items-center gap-1.5 cursor-pointer ${
                      hasAudio
                        ? "border-ok bg-ok/10 text-fg"
                        : "border-line bg-raised text-muted hover:text-fg"
                    }`}
                  >
                    <Mic className="w-3.5 h-3.5" strokeWidth={1.6} />
                    Voice STT
                  </button>
                )}
              </div>

              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => void stopStreaming()}
                  className="px-3 py-1 rounded-[4px] border border-brand text-fg hover:bg-brand/15 text-[12px] font-semibold whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {t.stop}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => void handleSend()}
                  className="px-3 py-1 rounded-[4px] bg-brand hover:bg-brand-hover disabled:opacity-45 text-white text-[12px] font-semibold whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {t.send}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {shownTurn && (
        <ErrorBoundary key={shownTurn.id} name="source" className="w-[240px] shrink-0 border-l border-line bg-pane" onClose={() => setShown(null)}>
          <SourcePanel
            t={t}
            sources={shownTurn.sources!}
            answer={splitThink(shownTurn.content).answer}
            selected={shown!.n}
            onSelect={(n) => showSource(shownTurn.id, n)}
            onOnly={
              isStreaming || busy !== null || recording || attach.reading !== null || (simple && stage !== "ready")
                ? undefined
                : (file) => void handleOnly(shownTurn, file)
            }
            onClose={() => {
              wantSources.current = false;
              setShown(null);
            }}
          />
        </ErrorBoundary>
      )}
    </div>
  );
}
