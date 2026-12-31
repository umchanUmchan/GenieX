# TICKET 파이썬으로 고친 파일의 줄바꿈(CRLF)이 LF로 바뀜

- 찾은 날: 2026-12-30, 클라우드 (PR 39 작업 중, 올리기 전에 고침)
- 증상: 몇 줄만 고쳤는데 `git diff --stat`이 파일 전체(1,563줄)를 바뀐 것으로 보여 줌
- 원인: `src/stores/useStudioStore.ts`, `src-tauri/src/storage/mod.rs`는 CRLF로 저장돼 있는데, 파이썬 텍스트 모드는 읽을 때 LF로 바꾸고 LF로 씀
- 해결: CRLF로 되돌림
- 다음부터: 저장소 파일은 바이트 모드(또는 `newline=""`)로 읽고 쓰고, 커밋 전에 `git diff --stat`의 줄 수를 확인
