# README 새로 쓰기 탐색 (2026-12-30, main 292cd82)

- 저장소 umchanUmchan/GenieX는 공개(public). 릴리스는 v0.4.1 초안 하나, 태그 없음. PR 템플릿과 라이선스 파일 없음.
- 기능 문구 확인 위치: `src/lib/beginnerText.ts`, `chatText.ts`, `libraryText.ts`, `beginner.ts`(추천 모델, 10GB 기준), `device.ts`, `x64_compat.rs`(자동: 외장 GPU 있으면 GPU, 없으면 CPU), `docs/mod.rs`(형식, 50MB).
- README의 속도 값 출처: Dell은 EXPLORE-dell-photo-model.md와 장치 메뉴 확인, HP는 RESEARCH-20261229T170213-56e1.md(엔진에 직접), 스냅드래곤은 EXPLORE-snapdragon 장치 메뉴 확인.
- README를 고칠 때 함께 볼 것: 앱 업데이트 확인은 로그인 없이 GitHub 릴리스를 읽는다. 저장소를 비공개로 바꾸면 동작하지 않는다.

## 화면 사진 (PR 46)
- `shots/shoot.cjs`: `pnpm dev`를 띄운 뒤 `node shoot.cjs document library models`. Tauri 명령을 흉내 내고 지어낸 문서와 답을 씀. 0.5.0 화면.
- 저장소가 공개라서 실제 이름, PC, 경로, 대화는 넣지 않는다.

## 앱의 목적 (PR 47)
- 2026-12-31: GenieX를 편하게 쓰려고 만든 앱이고 QAI Hub 홍보 목적도 있다. 개인 프로젝트로 표기.
- 사용자 다음 순서: 스냅드래곤 경험 다듬기(문서+사진 이어 묻기, 뜻으로 찾기), 첫 화면에서 NPU와 CPU 비교. 둘 다 다른 스레드. 아직 없는 기능이라 README에 안 씀.
- 참고: 짧은 질문은 CPU(29 tok/s)가 NPU(21 tok/s)보다 빨랐다. NPU의 장점은 CPU 사용률(5~12% 대 93~100%)이고 전력은 재지 않았다.
