# npu-compare/measure.py: GenieX 답 줄을 읽지 못해 첫 글자·토큰 수가 빔

- 상태: 열림 (2026-12-31, 스냅드래곤). 노트북에서는 사본 `measure-fixed.py`로 다시 잼. 원본은 그대로.
- 증상: 모든 줄이 `first None`, `read None`, `write None`, 답 글 빈 문자열. 오류는 안 남.
- 원인: GenieX 0.14.0은 `data:{...}`처럼 콜론 뒤에 빈칸 없이 보냄. 스크립트는 `data: `(빈칸 있음)만 읽음.
- 고침: `line.startswith("data:")`, `line[5:].strip()`.
- 배운 것: 측정 스크립트는 답 글이 비면 멈추게 할 것.
