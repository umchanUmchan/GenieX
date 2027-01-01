# TICKET#37: `cargo test --release` 뒤의 exe는 창이 열리지 않음

- 발견: 2026-12-30, HP. 앱 문제가 아니라 시험 순서 문제
- 증상: 시험용 앱을 켰는데 90초 동안 앱 화면을 찾지 못함
- 원인(추정): `cargo test --release`가 `target\release\geniex-studio.exe`를 화면 파일이 빠진 개발용으로 다시 만듦. `pnpm tauri build`로 다시 만들자 정상
- 막는 법: `pnpm tauri build --no-bundle` 직후에 exe를 `builds\`로 복사하고, 그 다음에 `cargo test`를 돌림
