/** Wording of the "내 문서" page. */
import type { FolderProblem, Language, LibraryErrorCode, UiMode } from "../types/studio";

const KO = {
  title: "내 문서",
  intro: "폴더를 한 번 고르면, 그 안의 문서 전체에서 답을 찾아 원문과 함께 보여 줍니다.",
  introBusy: "준비하는 동안에도 물어볼 수 있습니다.",
  ask: "물어보기",
  pickTitle: "어느 폴더에서 찾을까요?",
  pickNote: "Word, PDF, 한글(HWP, HWPX), 텍스트 파일을 읽습니다. 고른 폴더만 읽고, 원본 파일은 바꾸지 않습니다.",
  pick: "폴더 고르기",
  add: "폴더 더하기",
  folderProblems: {
    tooBroad: "이 폴더는 문서가 아닌 파일까지 너무 많이 들어 있습니다. 문서를 모아 둔 폴더를 골라 주세요.",
    known: "이미 찾고 있는 폴더에 들어 있어서 따로 더하지 않아도 됩니다.",
    missing: "그 폴더를 열 수 없습니다. 다른 폴더를 골라 주세요.",
  } satisfies Record<FolderProblem, string>,
  files: (n: number) => `문서 ${n.toLocaleString("ko-KR")}개`,
  looking: "문서를 찾는 중입니다",
  pause: "잠시 멈춤",
  resume: "계속하기",
  remove: "빼기",
  removeAsk: "이 폴더를 뺄까요? 원본 파일은 그대로 있습니다.",
  cancel: "취소",
  missing: "이 폴더가 지금은 보이지 않습니다. 옮겼거나, 드라이브가 빠져 있을 수 있습니다. 전에 읽은 내용으로는 계속 찾습니다.",
  noDocuments: "이 폴더에는 읽을 수 있는 문서가 없습니다.",
  byWords: "단어로 찾기",
  byMeaning: "뜻으로 찾기",
  allReady: (n: number) => `${n.toLocaleString("ko-KR")}개 모두 준비됨`,
  someReady: (n: number) => `${n.toLocaleString("ko-KR")}개 준비됨`,
  paused: "멈춤",
  newest: "최근 문서부터",
  left: (seconds: number) =>
    seconds < 60 ? "1분 안에 끝남" : seconds < 5400 ? `약 ${Math.round(seconds / 60)}분 남음` : `약 ${Math.round(seconds / 3600)}시간 남음`,
  tooMany: (n: number) => `문서가 많아서 최근에 고친 ${n.toLocaleString("ko-KR")}개에서만 찾습니다.`,

  meaningFacts: "권장 · 278MB · 한 번만 내려받기",
  meaningNote: '"벌금"이라고 물어도 "지체상금"을 찾고, 영어 문서도 한국어로 물을 수 있습니다.',
  meaningFrom: "Google EmbeddingGemma · 이용 약관을 읽고 동의한 뒤 내려받습니다",
  meaningGet: "약관 보고 받기",
  meaningWithout: "받지 않아도 단어로 찾기는 바로 쓸 수 있습니다.",
  meaningReady: "준비됐습니다. 질문과 다른 말로 쓰인 내용도 찾습니다.",
  meaningWorking: "문서의 뜻을 읽고 있습니다. 답변을 쓰는 동안에는 쉬었다가 이어서 합니다.",
  meaningPaused: "폴더를 멈춰 두어서 다 준비되지 않았습니다. 폴더의 \"계속하기\"를 누르면 이어서 합니다.",
  meaningBattery: "배터리로 쓰는 중이라 쉬고 있습니다. 전원을 연결하면 이어서 합니다.",
  meaningOnBattery: "배터리로도 계속하기",
  meaningFailed: "뜻으로 찾기가 멈췄습니다. 단어로 찾기는 그대로 됩니다.",
  meaningAgain: "다시 해 보기",
  meaningNoEngine: "AI 실행 프로그램(llama.cpp)을 준비한 뒤에 쓸 수 있습니다. 그때까지는 단어로 찾습니다.",
  meaningUnavailable: "Snapdragon PC에서는 아직 단어로 찾기만 쓸 수 있습니다. 문서에 쓰인 말을 그대로 넣어 물어보세요.",
  modelRemove: "모델 지우기",
  modelRemoveAsk: "지울까요? 다시 쓰려면 278MB를 새로 받아야 합니다.",

  problems: (n: number) => `다 읽지 못한 파일 ${n.toLocaleString("ko-KR")}개`,
  problemFile: "파일",
  problemWhy: "까닭",
  problemMore: (n: number) => `외 ${n.toLocaleString("ko-KR")}개`,
  problemsShown: (n: number) => `처음 ${n}개만 보여 줍니다.`,
  retry: "다시 읽기",
  errors: {
    partial: "일부만 읽었습니다. 그림으로 된 쪽이 있거나 문서가 너무 깁니다.",
    cloudOnly: "OneDrive에만 있고 이 PC에는 없습니다. 파일을 한 번 열면 읽습니다.",
    unreadable: "다른 프로그램에서 쓰고 있거나 볼 권한이 없습니다.",
  } satisfies Partial<Record<LibraryErrorCode, string>>,

  data: (size: string) => `찾기용 자료 ${size}`,
  dataNote: "문서의 글이 이 PC에 한 벌 더 저장됩니다. 지워도 원본 파일은 그대로입니다.",
  clear: "모두 지우기",
  clearAsk: "폴더 목록과 찾기용 자료를 모두 지울까요? 원본 파일은 그대로 있습니다. 지난 대화에 인용된 글은 그 대화를 삭제해야 지워집니다.",
  failed: (e: string) => `하지 못했습니다. 원인: ${e}`,
};

export type LibraryText = typeof KO;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const EN: LibraryText = {
  title: "My documents",
  intro: "Pick a folder once. Answers are then found in all documents in it, and shown with the source text.",
  introBusy: "You can ask while this is being prepared.",
  ask: "Ask",
  pickTitle: "Which folder should be searched?",
  pickNote: "Word, PDF, HWP, HWPX and text files are read. Only the folder you pick is read, and the original files are not changed.",
  pick: "Choose a folder",
  add: "Add a folder",
  folderProblems: {
    tooBroad: "This folder has too many files that are not documents. Choose the folder where you keep your documents.",
    known: "This folder is inside one that is searched already.",
    missing: "That folder cannot be opened. Choose another one.",
  },
  files: (n) => count(n, "document"),
  looking: "Looking for documents",
  pause: "Pause",
  resume: "Continue",
  remove: "Remove",
  removeAsk: "Remove this folder? The original files stay as they are.",
  cancel: "Cancel",
  missing: "This folder is not there now. It may have been moved, or its drive is unplugged. What was read before can still be found.",
  noDocuments: "There are no documents in this folder that can be read.",
  byWords: "Search by words",
  byMeaning: "Search by meaning",
  allReady: (n) => `All ${n.toLocaleString("en-US")} ready`,
  someReady: (n) => `${n.toLocaleString("en-US")} ready`,
  paused: "Paused",
  newest: "newest first",
  left: (seconds) =>
    seconds < 60 ? "done within a minute" : seconds < 5400 ? `about ${Math.round(seconds / 60)} min left` : `about ${Math.round(seconds / 3600)} h left`,
  tooMany: (n) => `There are many documents, so only the ${n.toLocaleString("en-US")} changed last are searched.`,

  meaningFacts: "Recommended · 278 MB · downloaded once",
  meaningNote: 'Asking about a "fine" also finds a "penalty", and Korean documents can be asked about in English.',
  meaningFrom: "Google EmbeddingGemma · downloaded after you read and accept its terms",
  meaningGet: "Read the terms and download",
  meaningWithout: "Search by words works right away without it.",
  meaningReady: "Ready. Text that uses other words than your question is found too.",
  meaningWorking: "Reading what your documents mean. This pauses while an answer is being written.",
  meaningPaused: "Not all prepared, because a folder is paused. Press \"Continue\" on the folder to go on.",
  meaningBattery: "Resting while the PC runs on battery. It goes on when the PC is plugged in.",
  meaningOnBattery: "Go on with battery",
  meaningFailed: "Search by meaning has stopped. Search by words still works.",
  meaningAgain: "Try again",
  meaningNoEngine: "This works once the program that runs the AI (llama.cpp) is installed. Until then, words are searched.",
  meaningUnavailable: "On Snapdragon PCs only search by words is available so far. Use the words that are in your documents.",
  modelRemove: "Delete the model",
  modelRemoveAsk: "Delete it? To use it again, 278 MB have to be downloaded again.",

  problems: (n) => `${count(n, "file")} not fully read`,
  problemFile: "File",
  problemWhy: "Reason",
  problemMore: (n) => `and ${n.toLocaleString("en-US")} more`,
  problemsShown: (n) => `Only the first ${n} are shown.`,
  retry: "Read again",
  errors: {
    partial: "Only a part was read. Some pages are pictures, or the document is too long.",
    cloudOnly: "It is only on OneDrive and not on this PC. Open the file once and it will be read.",
    unreadable: "Another program is using it, or you are not allowed to open it.",
  },

  data: (size) => `Search data: ${size}`,
  dataNote: "The text of your documents is stored a second time on this PC. Deleting it leaves the original files as they are.",
  clear: "Delete all",
  clearAsk:
    "Delete the list of folders and all search data? The original files stay as they are. Text quoted in past chats is deleted only with those chats.",
  failed: (e) => `That did not work. Reason: ${e}`,
};

export const libraryText = (mode: UiMode, language: Language): LibraryText => (mode === "beginner" && language === "ko" ? KO : EN);

/** "8 MB" */
export function sizeText(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb < 1 ? `${Math.max(1, Math.round(bytes / 1024))}KB` : mb < 1024 ? `${Math.round(mb)}MB` : `${(mb / 1024).toFixed(1)}GB`;
}
