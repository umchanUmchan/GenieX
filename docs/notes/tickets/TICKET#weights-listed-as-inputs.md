# TICKET: 가중치를 입력 목록에도 적은 옛 방식 ONNX는 AI Hub 변환이 실패함

- 발견: 2026-12-30, 스냅드래곤 노트북, GenieX Studio 0.4.2 (b92c3d2)
- 상태: 열림. 0.4.2 공개를 막지 않음. 앱에서 미리 알려 주는 개선은 다음 버전 제안(결정 전)
- 사용자에게 주는 영향: 낮음. 변환이 1분쯤 뒤 실패로 끝나고 "Why?"에 영어 이유가 나온다. 파일은 망가지지 않는다.

## 증상
가중치가 별도 파일(.data)에 있고, 그 가중치 이름이 그래프 입력 목록에도 있는 ONNX를 올리면 Compile 작업이 실패한다.

| 파일 | 앱이 보낸 입력 정보 | 결과 |
|---|---|---|
| tiny-with-weights.onnx (`w`가 입력 목록에 있음) | 없음 | 실패: Input name 'w' used in input_spec is already an existing tensor |
| 같은 파일 | x만 | 실패: input_shapes가 모델에서 읽은 입력(x, w)과 다름 |
| tiny-weights-normal.onnx (`w`를 입력 목록에서 뺌, 나머지는 같음) | 없음 | 성공 |

## 원인
AI Hub가 별도 파일에 있는 가중치를 입력으로 센다. 앱의 입력 목록은 `x`만 보여 주므로 화면에서는 이상을 알 수 없다. 가중치가 파일 안에 들어 있는 tiny-open-shape-ir8.onnx는 `w`가 입력 목록에 있어도 Dell에서 성공했다.

처음에는 "앱이 입력 정보를 보내지 않아서"라고 추측했지만, 두 번째 시험에서 틀린 것으로 확인됐다.

## 피하는 방법
가중치를 입력 목록에 넣지 않고 다시 내보낸다. PyTorch는 `keep_initializers_as_inputs=False`(기본값)를 쓴다.

## 제안 (Claude, 결정 전)
파일을 고를 때 앱이 이 형식을 알아보고, 올리기 전에 한 줄로 알려 준다. `aihub_jobs.py`의 `read_onnx`가 이미 두 목록을 모두 읽으므로 작은 변경이다.
