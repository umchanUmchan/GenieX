# EXPLORE: 코드 탐색 기록

## 2026-12-28 하드웨어 사용량과 로그 (PR 25)

- 실시간 수치: `src-tauri/src/commands_perf.rs`의 `telemetry_sample`을 화면이 2초마다 부른다. 전문가 모드에서 창이 보일 때만 돈다 (`src/lib/useTelemetryPolling.ts`).
- 사용률과 장치 메모리: `src-tauri/src/telemetry/pdh.rs`. Windows 성능 카운터를 어댑터 LUID로 나눈다.
- 모델이 장치별로 쓰는 메모리: `src-tauri/src/telemetry/memory.rs`. 엔진 로그의 `buffer size` 줄을 읽는다.
- 엔진 실행: x64는 `runtime/x64_compat.rs`(llama-server), Snapdragon은 `runtime/geniex_local.rs`(geniex serve).
- 엔진 출력은 `runtime/proc.rs`의 `spawn_managed`가 한 줄씩 넘기고, 화면에서는 `useStudioStore.logs`에 최대 5,000줄이 남는다.
- 화면: `src/components/MonitorWindow.tsx`(상세 창), `TrendChart.tsx`(차트), `TelemetryPanel.tsx`(오른쪽 패널). 저장 파일은 `src/lib/resourceReport.ts`가 만든다.
- 답변별 속도: `src-tauri/src/runtime/sse.rs`가 스트림의 마지막 조각에서 읽고, `useTelemetryStore.replies`에 최대 1,000개가 남는다. 채팅과 Arena 모두 기록한다.
- PC 사양: `src-tauri/src/hardware/mod.rs`가 읽고 `src/lib/pcInfo.ts`가 표시할 항목을 고른다. 폴더 경로에는 계정 이름이 있어 표시하지 않는다.
- 일부 파일은 줄 끝이 CRLF다. 스크립트로 고칠 때 유지해야 한다.

## 2026-12-28 Cloud_Jobs.qai 모델 변환 (PR 26)

- 화면: `src/components/CloudByomView.tsx`(연결, 작업 목록), `src/components/cloud/ConvertPanel.tsx`(변환 양식). 순수 함수는 `src/lib/cloudJobs.ts`.
- 명령: `src-tauri/src/commands_cloud.rs`. 옵션 문자열과 값 검사: `src-tauri/src/runtime/aihub_cloud.rs`의 `submit_payload`.
- AI Hub와 말하는 곳은 `src-tauri/bridge/aihub_jobs.py` 하나다. 앱 전용 Python 환경에서 공식 `qai-hub` 클라이언트를 부른다. 테스트는 같은 폴더의 `test_aihub_jobs.py`.
- 토큰은 Windows 자격 증명 관리자에 있고, 호출할 때마다 임시 홈 폴더로만 전달된다. 임시 파일도 그 폴더에 쌓이고 끝나면 지워진다.
- 전송은 한 번에 하나만 돈다 (`state.transfer`). 취소는 `store_cancel_transfer`.

## 2026-12-28 이어지는 질문의 첫 답 (PR 28)

- 다음 요청에 보낼 대화는 `src/lib/chatHistory.ts`가 고른다. 메시지 12개, 컨텍스트 절반이 한도다.
- 답변이 끝나면 `useStudioStore.sendPrompt`가 `read_ahead` 명령을 부르고, `runtime/x64_compat.rs`의 `read_ahead`가 엔진에 미리 읽힌다. 새 채팅은 `finish_read_ahead`에서 기다리거나 취소한다.
- Snapdragon의 geniex serve는 이 기능을 쓰지 않는다.

## 2026-12-29 문서 첨부를 넣을 자리 (사전 조사, main d2e556d)

- 첨부 버튼과 입력창: `src/components/ChatPlayground.tsx`. 지금은 사진(최대 4장)과 음성 1개만 받는다. "문서" 버튼은 `t.image` 버튼 앞에 넣으면 된다.
- 보내기: `src/stores/useStudioStore.ts`의 `sendPrompt`. 대화에 저장되는 글과 모델에 보내는 글이 같다. 문서 문단을 붙이려면 둘을 나눠야 한다. 그러지 않으면 지난 대화에 문단이 그대로 쌓인다.
- 지난 대화 다시 보내기: `src/lib/chatHistory.ts`의 `chatHistory`. 컨텍스트의 절반만 쓰므로 문단 900토큰을 더해도 4,096토큰 안에 들어간다. 토큰 수는 같은 파일의 `textTokens`로 어림한다.
- 미리 읽기(PR 28): 질문마다 고른 문단이 달라지므로, 문단을 대화 앞쪽에 넣으면 이어지는 질문에서 처음부터 다시 읽는다. 문단은 마지막 질문 바로 앞에 넣는 것이 좋아 보인다(시험 전).
- 파일을 끌어다 놓기: `tauri.conf.json`의 `dragDropEnabled`가 false라서 웹 방식의 끌어다 놓기를 쓴다. 파일 경로가 아니라 내용(바이트)이 온다. Rust 쪽 읽기 함수는 바이트를 받아야 한다.
- 다른 PC에 연결해 쓰는 기능(`remoteConnect`)이 있다. 이때는 문단이 그 PC로 간다. "PC 밖으로 나가지 않습니다" 표시는 이 PC에서 모델을 돌릴 때만 켜야 한다.

## 2026-12-29 문서 첨부가 들어간 자리 (PR 34)
- 읽기: `src-tauri/src/docs/` (`office.rs` Word와 한글, `pdf.rs`, `text.rs`, `worker.rs` 별도 프로세스, `word.rs` Word 저장). 앱을 `--read-document`로 다시 실행해 읽고, 화면에서는 `commands_docs.rs`의 `document_*` 명령으로 부른다.
- 찾기와 질문: `src/lib/document.ts`. 문단 나누기, 단어로 찾기, 모델에 줄 글, 답의 근거와 숫자 확인이 모두 여기 있다. `useStudioStore.sendPrompt`가 `documentRequest`로 요청을 만든다.
- 화면: `src/components/document/`. 근거는 DB 표 `message_sources`에 JSON으로 남는다.
- 답변을 메일과 Word로: `src/lib/richText.ts`.
- 줄바꿈 주의: `lib.rs`, `storage/mod.rs`, `useStudioStore.ts`, `tauri.ts`, `studio.ts`, `index.css`, `package.json`은 CRLF다. 도구로 고치면 LF로 바뀌어 파일 전체가 변경으로 잡힌다. 커밋 전에 `git diff --stat`으로 확인한다.
- 화면을 브라우저에서 확인하는 도구: `docs/notes/doc-attach/test/ui/` (엔진 응답은 흉내, 문서 읽기는 실제 코드).

## 2026-12-30 작은 수정 묶음에서 확인한 위치 (PR 35)
- PC가 스냅드래곤인지: `hardware.isWosArm64`. 숨김 규칙은 `src/lib/platform.ts`, 감싸는 부품은 `src/components/SnapdragonOnly.tsx`.
- 화면 오류 보호: `src/components/ErrorBoundary.tsx`, 감싸는 곳은 `App.tsx`·`main.tsx`·`ChatPlayground.tsx`.
- 이름 가리기: `src/lib/cloudJobs.ts`의 `maskText`·`maskMessage`, 화면은 `CloudByomView.tsx`.
- 일부 소스는 CRLF라 줄바꿈을 유지해야 한다.

## 2026-12-30 "답이 이상해요" 버튼이 들어간 자리 (PR 37)
- 버튼과 세 선택: `src/components/AskAgain.tsx`. 답 아래 버튼 줄(`AnswerActions.tsx`)의 오른쪽 끝에 들어간다. 누른 뒤의 일은 `ChatPlayground.tsx`의 `handleAgain`.
- 다시 묻기: `useStudioStore.askAgain` → `sendPrompt(..., { again: true })`. 질문은 새로 저장하지 않고 답만 하나 더 저장한다. DB 구조는 바꾸지 않았다.
- 한 질문에 답이 여러 개일 때 어느 답이 유효한지: `src/lib/replies.ts`. 잇달아 있는 답 중 마지막으로 성공한 것이다. 모델에 보내는 대화(`chatHistory`)도 이 규칙을 쓴다.
- 더 큰 모델 고르기: `src/lib/askAgain.ts`의 `biggerModel`. 모델 크기는 이름의 "4B"에서 읽고(`storeLogic.modelBillions`), 없으면 파일 크기로 어림한다. 없는 모델은 `beginner.modelPicks`에서 찾아 안내만 한다.
- "원문에서 확인하기": `document.answerSources`가 문서를 다 읽은 답에 `readAll`을 적고(대화와 함께 저장), `askAgain.lastQuestion`의 `check`가 파일을 열지 근거 글을 보여 줄지 알려 준다.
- 화면 시험 도구: `docs/notes/answer-again/test/ui/` (Tauri 부분과 문서 읽기는 흉내).

## 2026-12-30 "내 문서" 검색이 들어갈 자리 (main b92c3d2 기준, 코드 변경 없음)
- 검색 모델 돌리기: `src-tauri/src/runtime/x64_compat.rs`의 `X64CompatAdapter`가 llama-server를 받고 켠다. 같은 실행 파일을 `--embedding --device none -c 512 -b 512 -ub 512`로 하나 더 켜면 된다. 지금 구조는 llama-server를 하나만 띄우므로 채팅용과 따로 관리해야 한다.
- 색인 DB: 대화는 `hardware::default_data_dir()`의 `studio.db`에 있다(암호화하지 않음). 색인은 같은 폴더에 다른 파일로 둔다. rusqlite 0.32 `bundled`에 FTS5가 들어 있다.
- 약관 동의: `src/lib/license.ts`에 Gemma 규칙이, `storage/mod.rs`에 동의 기록 표 `license_consents`가 이미 있다. 검색 모델도 같은 길로 받게 한다.
- 파일 읽기, 문단 나누기, `isForAi`: PR 34의 `src-tauri/src/docs/`와 `src/lib/document.ts`. 문단 나누기는 지금 화면 쪽(TypeScript)에 있다. 폴더 전체는 창을 닫아도 멈추지 않게 Rust 쪽에서 해야 하므로 옮겨야 한다. 가장 큰 구조 변경이다.
- 스냅드래곤: llama-server가 없고 `geniex serve`만 있다. 임베딩을 할 수 있는지 확인하지 않았다.

## 2026-12-30 "내 문서"가 들어간 자리 (PR 41)
- 폴더 읽기와 색인: `src-tauri/src/library/`. `mod.rs` 전체 순서(훑기, 읽기, 뜻 준비, 쉬기), `scan.rs` 폴더 훑기와 거절할 폴더, `passages.rs` 문단 나누기, `store.rs` 색인 DB와 찾기, `embed.rs` 검색 모델을 켜고 끄기. 화면에서는 `commands_library.rs`의 `library_*` 명령으로 부른다.
- 저장: `%LOCALAPPDATA%\GenieXStudio\search\`에 `documents.db`와 검색 모델. 구조가 바뀌거나 파일이 깨지면 지우고 새로 만든다(원본에서 다시 읽을 수 있음).
- 문단 나누기가 두 곳에 있다: 첨부한 문서는 `src/lib/document.ts`, 폴더는 Rust `passages.rs`. 한쪽을 고치면 `pnpm vitest run passages -u` 뒤에 `cargo test`를 돌려 같은 결과인지 확인한다(`src-tauri/tests/fixtures/passages.json`).
- 질문과 답: `src/lib/library.ts`(검색어, 모델에 줄 글, 근거, "없습니다" 알아보기), `useStudioStore.sendPrompt`. 화면 글: `src/lib/libraryText.ts`. 화면: `src/components/library/`, 근거 칸은 `document/Sources.tsx`.
- 시험 도구: `docs/notes/my-docs-search/lab/`(실제 엔진으로 찾기와 답하기, 화면 흉내는 `ui/`). 클라우드 작업 폴더의 경로가 적혀 있다. 시험 문서는 `samples/`, 만든 화면은 `built/`.

- 2026-12-31 PR 49 스냅드래곤 확인: 사진 이어 묻기 한국어 9/10(맞음 6), 영어 10/10(맞음 10). 멈추기 정상, 멈춘 뒤 다음 답 1.1초. 영어 지체상금 답 틀림. 답 전문: pr49-snapdragon-run.txt
- 2026-12-31 PR 49 Dell 확인(cbb3b76, 앱 코드 20cc8c0, Qwen3.5-4B, 온도 0): 292cd82 빌드와 질문 10개의 답과 표시가 글자까지 같음. 멈추기 정상, 멈춘 뒤 다음 답 약 18초(TICKET#49)도 같음. 마눌 고양이 사진을 "작은 사슴"이라 답함(두 빌드 같음). 원본: Dell의 C:\gx-test\pr49\EXPLORE-dell-pr49.md

## 2026-12-31 스냅드래곤 뜻으로 찾기 확인
받기·켜짐·준비·삭제 정상, 검색 답 문단 1위 12/14, NPU 답은 4/14, 다른 언어 원문 바뀜 버그. 도구: test\tools\search-run.mjs, search-hits.mjs, prep-time.mjs (스냅드래곤 노트북).

## 2026-12-31 PR 50(24cec05) 스냅드래곤 앱 확인
추천 순서·AI Hub만 있을 때 정상, 내 문서 GGUF 11/14, VL-4B 4/14, VL 지시문 되풀이 1건, 받기는 라이선스 승인 대기. 원본: pr50-snapdragon-run.txt
- 2026-12-31 PR 50 Dell(692362b) 확인 통과: 8427a0a와 답, 원문, 보낸 글이 같음(내 문서 6개, 첨부 2개). "누가 고쳐 주나요?"는 질문으로 알아듣지만 답은 "문서에 없습니다"(원문은 옆에 보임).

## 2026-12-31 PR 50(0e589c1) VL-4B 다시 확인
7/14 맞음, 반대 2, 되풀이 없음, 멈추기 정상, 첫 글자 0.9~1.1초. 원본: pr50-vl4b-again-snapdragon.txt

## 2026-12-31 Dell: PR 51 확인 (통과)

- 빌드: `eb84d14` x64, 서명 없음, 설치하지 않음. cargo test 217개(211 + 4 + 2), vitest 326개, 라이선스와 QAIRT 검사 통과.
- 조건: Qwen3.5-4B, CPU, temperature 0, 깊게 생각하기 끔, 시험용 데이터 폴더, 새로 내려받은 것 없음. 비교 대상은 PR 50 빌드(`692362b`). 그 뒤 main `6ad52ec`까지의 차이는 `library.ts`(스냅드래곤 Qwen3-VL용)뿐.
- 첫 화면: NPU 비교 카드가 보이지 않음.
- 대화: 쉬운 모드와 전문가 모드 질문 각 1개, 답이 두 빌드에서 같음. 첫 답 4.4초/4.3초, 전체 10.7초/10.6초.
- 전문가 모드 사용량: 옆 패널의 값(속도, 메모리, CPU, GPU, iGPU 메모리)과 "Details, history and log" 창의 그래프, 마지막 답 기록이 같은 모양과 값. NPU는 둘 다 n/a. 사용량을 읽는 코드(`pdh.rs`)가 한 줄 바뀌었지만 이 PC에서 달라진 값은 없음.
- 새 명령 `usage_totals`는 이 PC에서 전력은 비어 있고(전력 계량기 없음) CPU 시간만 돌려줌. 카드가 없어 화면에는 쓰이지 않음.
- 설치된 0.5.0은 건드리지 않음.
- 확인하지 못한 것: 스냅드래곤에서 카드가 뜨고 비교가 되는지.

## 2026-12-31 스냅드래곤: PR 51(eb84d14) 첫 확인 (일부 실패)
- 통과: Qwen3 4B GGUF로 비교 2번(NPU 8.3초, CPU 23초와 41초, PC 전력 20W 안팎과 40~45W), 멈추기, 결과가 남는 것.
- 실패: Qwen3-VL-4B로 대화하던 중 비교하면 NPU가 다시 시작할 때까지 멈춤. tickets/TICKET#pr51-compare-vl-breaks-npu.md, 자료는 npu-compare/pr51-*.

## 2026-12-31 스냅드래곤: PR 51(e71d57e) 재확인 전반
- 통과: 카드는 Qwen3 4B GGUF에서만 나옴, "다시 여는 중"에도 멈추기가 들음, 그 뒤 NPU로 답함.
- 실패: 배터리에서 CPU 쪽이 17분이 지나도 안 끝남. 4482828에서 고침. 자료 npu-compare/pr51fix-*, tickets/TICKET#pr51-compare-cpu-on-battery.md

## 2026-12-31 스냅드래곤: PR 51(4482828), 충전기 꽂음 (통과)
- 비교 5번 연속 정상, 매번 뒤 질문에 NPU 초당 21.7토큰. VL-4B에서 카드 없음, 사진 질문 정상.
- NPU 첫 글자 1.6초, 전체 8.3초, 19~20W. CPU 첫 글자 7.3~8.2초, 전체 12.5~14.2초, 60~78W. 다시 시작하기 전에는 CPU가 23~41초였다. 같은 PC에서도 CPU 값은 2~3배 달라진다.
- "받기" 시험 통과(e71d57e, 배터리): npu-compare/pr51fix-get.txt

## 2027-01-01 스냅드래곤: PR 51(d29a73e)
- 통과: 비교 2번, 실행 장치 CPU로 대화와 Qwen3.5 4B 사진 질문, "자동"으로 되돌리기, 배터리에서 누르면 바로 알림.
- 실패: CPU에서 모델을 여는 중에 충전기를 뽑으면 2분 뒤 엉뚱한 안내로 끝남. e76e07d에서 고침. 자료 npu-compare/pr51-d29a73e-*

## 2027-01-01 스냅드래곤: PR 51(e76e07d) 마지막 확인 (통과)
- 비교 1번 정상. 전원이 끊긴 것을 흉내 내면 모델을 여는 중에는 5.1초, 답하는 중에는 6.6초에 충전기 알림이 뜨고 다음 질문에 NPU로 답함. 자료 npu-compare/pr51-e76e07d-snapdragon.txt
