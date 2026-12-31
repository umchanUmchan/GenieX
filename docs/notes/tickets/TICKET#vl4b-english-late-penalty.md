# VL-4B가 영어로 지체상금을 틀리게 답함

- 확인: 2026-12-31, 스냅드래곤, `qualcomm/Qwen3-VL-4B-Instruct` NPU, 온도 0, `contract.docx` + `penguin.png`, PR 49(20cc8c0) 시험 빌드.
- 질문: `What happens if the delivery is late?`
- 답: `If the delivery is late, the penalty is 1,000 per day of delay, up to 10% of the total contract amount. [6]` (2번 중 2번)
- 원문: 지체 1일마다 **계약 금액의 1,000분의 1.5**, 총액은 10%를 넘지 않음. "1,000 per day"는 틀린 값이다.
- 같은 문서를 한국어로 물으면 4번 모두 맞음.
- 사진 이어 묻기 수정 전에도 같은지는 보지 않음(문서 답 경로는 PR 49에서 바뀌지 않음).
- 상태: 열림. 영어 문서 답의 숫자 확인이 필요.
