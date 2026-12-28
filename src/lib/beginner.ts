/** Rules and Korean wording of the beginner screen (no UI here, so they can be tested). */
import type { Notice } from "../stores/useModelStore";
import type { CatalogEntry, ModelCatalogEntry, RuntimeStatus, StoreSnapshot, TargetMode } from "../types/studio";
import { canonicalModelName, entryView } from "./storeLogic";

/** What still has to be done before the first chat. */
export type SetupStage = "checking" | "engine" | "model" | "ready";

export function setupStage(s: {
  runtime: RuntimeStatus | null;
  target: TargetMode;
  catalogLoaded: boolean;
  offered: ModelCatalogEntry[];
}): SetupStage {
  if (!s.runtime || !s.catalogLoaded) return "checking";
  if (s.target === "wos" && !s.runtime.geniex.detected) return "engine";
  if (s.target === "x64" && !s.runtime.x64.ready) return "engine";
  return s.offered.length > 0 ? "ready" : "model";
}

export interface Pick {
  entry: CatalogEntry;
  title: string;
  why: string;
}

/** Shown in this order; the first one that is left is marked as recommended. */
const PICKS: Record<"wos" | "x64", { id: string; title: string; why: string }[]> = {
  wos: [
    { id: "aihub:qwen3_4b_instruct_2507", title: "일상 대화", why: "질문, 글쓰기, 요약에 두루 쓰기 좋습니다." },
    { id: "aihub:qwen3_vl_4b_instruct", title: "사진 이해", why: "사진이나 화면을 보여 주고 물어볼 수 있습니다." },
    { id: "aihub:qwen3_1_7b", title: "가벼운 모델", why: "크기가 작습니다. 대신 답변이 단순할 수 있습니다." },
  ],
  x64: [
    { id: "gguf:unsloth/Qwen3-4B-GGUF", title: "일상 대화", why: "질문, 글쓰기, 요약에 두루 쓰기 좋습니다." },
    { id: "gguf:unsloth/Qwen3-VL-2B-Instruct-GGUF", title: "사진 이해", why: "사진이나 화면을 보여 주고 물어볼 수 있습니다." },
    { id: "gguf:unsloth/Qwen3-0.6B-GGUF", title: "가벼운 모델", why: "크기가 아주 작습니다. 대신 답변이 단순할 수 있습니다." },
  ],
};

/** The few models worth offering first: obtainable on this PC and not installed yet. */
export function modelPicks(snap: StoreSnapshot, target: TargetMode): Pick[] {
  if (target === "remote") return [];
  return PICKS[target].flatMap(({ id, title, why }) => {
    const entry = snap.catalog.entries.find((e) => e.id === id);
    if (!entry) return [];
    const view = entryView(entry, snap, target);
    const obtainable = view.action === "pull" || view.action === "download";
    return obtainable && !view.installed ? [{ entry, title, why }] : [];
  });
}

export function modelTitle(models: ModelCatalogEntry[], id: string): string {
  const key = (x: string) => canonicalModelName(x.split(":")[0]).toLowerCase();
  const hit = models.find((m) => key(m.id) === key(id));
  return hit?.displayName ?? id.slice(id.lastIndexOf("/") + 1);
}

/** Stored attachment labels are English ("IMAGE x2 + AUDIO 3.1 s (native)"). */
export function attachmentLabelKo(label: string): string {
  return label
    .replace(/(?:BASE64_)?IMAGE x(\d+)/, "사진 $1장")
    .replace(/AUDIO ([\d.]+) s(?: \([^)]*\))?/, "음성 $1초");
}

const NOTICES: Record<NonNullable<Notice["code"]>, string> = {
  downloaded: "모델을 받았습니다. 이제 대화할 수 있습니다.",
  cancelled: "내려받기를 취소했습니다.",
  declined: "라이선스에 동의하지 않아 내려받지 않았습니다.",
  removed: "모델을 삭제했습니다.",
  busy: "다른 내려받기가 진행 중입니다. 끝난 뒤 다시 시도해 주세요.",
};

export function noticeKo(n: Notice): string {
  return n.code ? NOTICES[n.code] : n.ok ? n.text : `작업을 마치지 못했습니다. 원인: ${n.text}`;
}

const STAGES: Record<string, string> = {
  resolve: "준비 중",
  download: "내려받는 중",
  verify: "파일 확인 중",
  extract: "압축 푸는 중",
  install: "설치 시작하는 중",
  done: "마무리 중",
};

export function stageKo(stage: string, pct: number | null): string {
  return `${STAGES[stage] ?? "진행 중"}${pct === null ? "" : ` ${pct}%`}`;
}

/** What to do about a failed update. The technical reason stays in the message. */
export function updateErrorKo(error: string): string {
  if (/still running|already running/.test(error)) return "답변이나 다운로드가 끝난 뒤에 다시 눌러 주세요.";
  if (/not signed/.test(error)) return "내려받은 파일이 정상 배포판이 아니어서 설치하지 않았습니다.";
  if (/No published version/.test(error)) return "아직 배포된 새 버전이 없습니다.";
  return `업데이트하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. 원인: ${error}`;
}
