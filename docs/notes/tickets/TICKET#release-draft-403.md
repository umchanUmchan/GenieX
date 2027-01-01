# 클라우드 스레드에서 GitHub 릴리스 초안을 만들 수 없음 (2026-12-30 23:57 KST)

- 하려던 일: 0.5.0 릴리스 초안(Draft) 생성 (`POST /repos/umchanUmchan/GenieX/releases`, `draft: true`).
- 결과: HTTP 403 "Creating, editing, or deleting releases is not permitted for this session type."
- 원인: 저장소 권한(admin, push 있음)이 아니라 클라우드 세션 종류의 제한.
- 다음부터: 클라우드 스레드에서 릴리스 만들기를 시도하지 않는다. 사용자가 GitHub에 로그인한 PC나 웹 화면에서 한다.
- 만들어진 것 없음. 기존 릴리스는 v0.4.1 초안 하나, 태그 없음.
