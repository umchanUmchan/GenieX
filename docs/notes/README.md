# 작업 기록

GenieX Studio를 만들면서 남긴 조사, 결정, 문제 해결 기록과 시험 스크립트입니다. 앱을 쓰는 방법은 [저장소의 README](../../README.md)를 보세요.

작업할 때 쓴 글을 거의 그대로 옮겼습니다. 그래서 지난 상태를 적은 줄이 있고, 시험 스크립트는 작업하던 클라우드 폴더 구조를 전제로 해 그대로는 돌지 않을 수 있습니다. 개인 정보와 일부 항목은 지우거나 바꿨습니다(`<user>`, `<work>`, `<id>`).

## 어디에 있나
| 찾는 것 | 파일 |
|---|---|
| 조사, 설계, 위험 | [RESEARCH.md](RESEARCH.md) (PC에서 쓴 것: `records/RESEARCH-hp.md`, `records/RESEARCH-snapdragon.md`) |
| 결정, 분기점, PR 이력 | [HISTORY.md](HISTORY.md) (`records/HISTORY-hp.md`, `records/HISTORY-snapdragon.md`) |
| 코드 위치 | [EXPLORE.md](EXPLORE.md) (`github-readme/EXPLORE.md`) |
| PC별 확인 결과 | `records/EXPLORE-dell-*.md`, `records/EXPLORE-hp.md`, `records/EXPLORE-snapdragon.md` |
| 출시 전 확인 목록 | `records/CHECK-HP-SNAPDRAGON-0.5.0.md` |
| 문제와 해결 | [tickets/](tickets/) |
| 기능별 확인 절차, 시험, 화면 | `answer-again/`, `doc-attach/`, `my-docs-search/`, `npu-compare/`, `one-model/`, `picture-source/`, `snapdragon-polish/` |

## 다음에도 지킬 것 (해결한 문제에서 배운 것)
- 저장소의 CRLF 파일은 CRLF를 유지한다: `tickets/TICKET#crlf-lost-by-python-edit.md`
- `cargo test --release` 뒤의 exe는 창이 열리지 않는다: `tickets/TICKET#37-cargo-test-replaces-app-exe.md`
- `bm25()`를 쓰는 표에 `detail=none`을 쓰지 않는다: `tickets/TICKET#fts5-detail-none-no-ranking.md`
- 모델 안내 문구를 바꾸면 지어내기와 부작용을 함께 시험한다: `tickets/TICKET#careful-wording-refused-writing.md`
- CPU 모드도 NPU를 열 수 있다. 엔진을 바꿔 띄우는 기능은 실물에서 여러 번 시험한다: `tickets/TICKET#pr51-compare-vl-breaks-npu.md`
- 새 모델을 추천하기 전에 기본 설정으로 사진과 글 질문을 모두 시험한다: `tickets/TICKET#38-picture-question-thinks-without-answer.md`
