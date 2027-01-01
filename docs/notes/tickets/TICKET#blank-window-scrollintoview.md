# TICKET: 원문 칸이 열릴 때 앱 화면 전체가 하얗게 됨

- 발견: 2026-12-29, 문서 첨부 개발 중 브라우저 시험에서. 출시된 버전에는 없는 문제다.
- 증상: 답변이 끝나 원문 칸이 열리면 창 전체가 비었다. 콘솔에는 "destroy is not a function".
- 원인: `useEffect(() => el.scrollIntoView())`처럼 중괄호 없이 썼다. 최신 Chromium(WebView2 포함)에서는 `scrollIntoView`가 Promise를 돌려주고, React는 그것을 정리 함수로 알고 부르다가 멈춘다.
- 수정: 중괄호로 감쌌다(`src/components/document/Sources.tsx`, 커밋 cf45d86). 다른 화면의 `useEffect`도 살펴봤고 같은 문제는 없었다.
- 재발 방지: `useEffect` 안에서 값을 돌려주는 함수를 부를 때는 반드시 중괄호로 감싼다.
- 남은 일: 화면 오류 하나가 앱 전체를 비우는 구조는 그대로다. 오류 보호 화면(ErrorBoundary)을 넣자고 제안함.

상태: 수정함. Dell 확인 전.

## 2026-12-30 추가
- 화면 영역마다 ErrorBoundary를 넣었다(PR 35, 초안). 브라우저에서 일부러 오류를 내 나머지 화면이 남는 것을 확인. Dell 확인 전.
