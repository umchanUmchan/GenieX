# TICKET#26: 스냅드래곤에서만 보이는 표시 오류 4개

> (2026-12-31 정리) 아래의 "병합 전"은 지난 상태입니다. PR 31 병합됨(GitHub에서 확인).

- 발견: 2026-12-29, 스냅드래곤 노트북, main `d2b068e` ARM64 빌드
- 상태: 고침. PR 31 (https://github.com/umchanUmchan/GenieX/pull/31, 480d0fa), 병합 전. 고친 앱을 이 노트북에서 실행해 확인함
- 사용자에게 주는 영향: 낮음. 동작은 맞고 글자만 틀렸다.

| 어디 | 잘못된 표시 | 고친 뒤 |
|---|---|---|
| "NPU memory"의 엔진 사용량, 저장한 파일 | NPU 전체가 5.3GB를 쓰는데 엔진만 14.2GB | NPU에서는 엔진 몫을 빼고 전체 사용량만 표시 |
| 답변 위의 엔진 이름, 로그, 저장한 파일 | CPU를 골라 CPU로 실행해도 "GenieX Local · Hexagon NPU" | "GenieX Local · CPU" |
| 전문가 모드의 실시간 사용량 | "geniex /status · vv0.14.0" | "v0.14.0" |
| 전문가 모드의 Advanced | "Untested on Snapdragon hardware from this PC." | 이번에 확인했으므로 문장을 뺌 |

## 원인
- 엔진 이름이 장치와 상관없이 하나로 정해져 있었다. 장치 메뉴(PR 23)가 생긴 뒤에도 그대로였다.
- Windows가 이 NPU에서는 프로그램별 메모리를 여러 번 겹쳐 센다. 모델 4개에서 모두 13~14.5GB로 나왔고, 전체 사용량(4~5.4GB)은 맞다.
- 최신 GenieX CLI가 버전을 "v0.14.0"처럼 v를 붙여 알려 주는데, 화면이 v를 한 번 더 붙였다.

## 참고: 고치지 않은 것
- AI Hub 모델에서 "Automatic"을 "NPU only"로 바꾸면 어차피 NPU로 실행되는데도 모델을 다시 연다(약 10초). 답에는 영향이 없다.
- AI Hub 4B 모델을 열 때마다 QNN 오류 줄(`Failed to map input buffer on NSP`, `Context 4 failed on pd 2` 등)이 로그에 남는다. 엔진이 NPU의 메모리 구역을 옮겨 가며 다시 시도하는 것으로 보이며(추정), 모델은 매번 정상으로 열리고 답도 맞다.
