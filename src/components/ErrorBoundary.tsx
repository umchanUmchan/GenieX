import { RotateCcw, TriangleAlert } from "lucide-react";
import { Component, type ReactNode } from "react";
import { useStudioStore } from "../stores/useStudioStore";

const TEXT = {
  ko: {
    part: "이 부분을 표시하지 못했습니다",
    app: "화면을 표시하지 못했습니다",
    help: "다시 시도해도 같으면 앱 화면을 새로 불러오세요.",
    retry: "다시 시도",
    reload: "화면 새로 불러오기",
    close: "닫기",
  },
  en: {
    part: "This part could not be shown",
    app: "The screen could not be shown",
    help: "If trying again does not help, reload the app screen.",
    retry: "Try again",
    reload: "Reload the screen",
    close: "Close",
  },
};

const button =
  "px-3 min-h-8 rounded-[4px] border border-line bg-raised hover:bg-line text-fg text-[12.5px] flex items-center gap-1.5 cursor-pointer";

interface Props {
  /** For the log. */
  name: string;
  children: ReactNode;
  /** "overlay" for dialogs, which have no place of their own in the layout. */
  variant?: "fill" | "overlay" | "app";
  /** Layout classes of the message box, so it stands where the broken part stood. */
  className?: string;
  /** Closes the part that broke; adds a button for it. */
  onClose?: () => void;
}

/**
 * Keeps an error while drawing one part of the screen from blanking the whole window: React
 * removes everything up to the nearest of these.
 */
export class ErrorBoundary extends Component<Props, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(e: unknown) {
    return { error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  }

  componentDidCatch(e: unknown) {
    useStudioStore.getState().appendLog("ui", `The ${this.props.name} view failed: ${String(e).slice(0, 300)}`);
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const { variant = "fill", className = "flex-1 min-w-0", onClose } = this.props;
    const t = TEXT[useStudioStore.getState().language];
    const box = (
      <div role="alert" className="max-w-[360px] space-y-2 text-center">
        <TriangleAlert className="w-5 h-5 mx-auto text-warn" strokeWidth={1.6} />
        <div className="text-[14px] font-semibold text-fg">{variant === "app" ? t.app : t.part}</div>
        <div className="text-[12.5px] text-muted">{t.help}</div>
        <div className="text-[11px] text-muted font-mono-tabular break-words">{error}</div>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <button type="button" className={button} onClick={() => this.setState({ error: null })}>
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.6} />
            {t.retry}
          </button>
          <button type="button" className={button} onClick={() => window.location.reload()}>
            {t.reload}
          </button>
          {onClose && (
            <button
              type="button"
              className={button}
              onClick={() => {
                onClose();
                this.setState({ error: null });
              }}
            >
              {t.close}
            </button>
          )}
        </div>
      </div>
    );
    if (variant === "overlay") {
      return (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60">
          <div className="rounded-[8px] border border-line bg-pane p-5">{box}</div>
        </div>
      );
    }
    const place = variant === "app" ? "h-screen w-screen bg-canvas" : `min-h-0 overflow-auto ${className}`;
    return <div className={`${place} flex items-center justify-center p-4`}>{box}</div>;
  }
}
