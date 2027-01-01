# PR 51: VL-4B를 쓰는 중에 비교하면 NPU가 멈춤 (다시 시작 전까지)

- 상태: 대비책을 넣고 스냅드래곤에서 확인함(e76e07d까지, 비교 8번 정상). NPU가 처음 멈춘 원인은 모름 (발견 2026-12-31, eb84d14, Snapdragon X Elite, GenieX CLI 0.14.0)
- 재현: 모델을 Qwen3 VL 4B(AI Hub)로 두고 첫 화면에서 "다시 재기". **다시 해 보려면 노트북의 NPU가 또 멈출 수 있음.**
- 순서 (앱 로그 `pr51-app-log.txt`):
  1. 비교 상대로 Qwen3.5 4B GGUF(그림도 읽는 모델)를 고름. NPU 쪽은 성공.
  2. CPU 쪽(`--compute cpu`, `GENIEX_VIT_COMPUTE=CPU`)에서 모델을 여는 즉시 `ggml-hexagon.cpp:2544 GGML_ASSERT(n_hvx > 0 && vtcm_size >= ...)`, SIGABRT.
  3. 대화 모델 VL-4B를 다시 여는 데서 `DspTransport.transport_config failed: rpc 0x0b`. 600초 동안 "다시 여는 중", "멈추기"가 안 들음, 그사이 질문 답 없음.
  4. 앱을 끄고 새 `geniex serve`로도: AI Hub 모델은 90초 넘게 안 열리고, GGUF는 NPU·CPU 모두 같은 assert로 죽음. 장치 관리자의 NPU는 "OK".
- 원인: 확정 못 함. 2에서 죽을 때 이미 NPU(DSP)가 응답하지 않았던 것으로 추정. 바로 앞에서 Qwen3.5를 NPU에서 돌린 서버를 끈 것이 의심됨. 같은 순서의 서버 교체는 Qwen3 4B GGUF에서 5번 정상이었음.
- 제안:
  1. 비교 상대는 글 전용 GGUF만(Qwen3 4B GGUF 우선). 그림 모델(Qwen3.5 4B)은 고르지 않기.
  2. 지금 쓰는 모델이 비교할 수 없는 모델(AI Hub)이면 카드를 숨기거나, 어떤 모델로 재는지 누르기 전에 보여 주기.
  3. "다시 여는 중"에도 "멈추기"가 듣게 하고, 실패하면 "PC를 다시 시작해 주세요"를 알려 주기.
- 관련: `TICKET#geniex-stuck-loading.md`는 서버를 다시 띄우면 풀렸음. 이번에는 풀리지 않음.

## 고친 것 (2026-12-31, e71d57e)
- 비교 카드는 Qwen3 4B Instruct 2507 GGUF(Q4_0)로 대화할 때만 나온다. 다른 모델을 대신 고르지 않는다. AI Hub 모델이나 Qwen3.5로 대화할 때는 숨는다.
- "다시 여는 중"에도 "멈추기"가 듣고, 60초가 지나면 스스로 그만둔다.
- 다시 열지 못하면 "PC를 다시 시작하면 NPU를 다시 쓸 수 있습니다"라고 알리고, 그 PC에서는 카드를 다시 보이지 않는다.

## 왜 CPU 모드인데 hexagon이 나오나
- llama.cpp는 hexagon 부품이 있으면 `--compute cpu`여도 NPU 세션을 하나 열어 본다. 그래서 NPU가 이미 멈춰 있으면 CPU로도 GGUF가 안 열린다. 앱이 부르는 것이 아니라서, 설정에서 "실행 장치"를 CPU로 바꿀 때도 같은 일이 생길 수 있다.
- 근거는 공개된 llama.cpp 소스(llama_cpp_python 0.3.38에 든 것)다. GenieX 0.14.0에 든 것과 줄 번호가 달라 같은 코드라고 단정하지 않는다.
- 시험해 볼 방법: 환경 변수 `GGML_HEXAGON_DEVICES=none`이면 그 소스에서는 NPU 장치가 0개가 된다(숫자 0은 1로 올려져 소용없음). 스냅드래곤에서 되는지 보기 전에는 앱에 넣지 않는다.

## 남은 위험
- NPU가 멈춘 까닭은 확정 못 했다. Qwen3 4B GGUF에서 괜찮았던 것은 몇 번의 시험일 뿐이다.

## 덧붙임 (2026-12-31 22:55 KST, d29a73e)
- 스냅드래곤에서 `GGML_HEXAGON_DEVICES=none`을 주면 HTP 장치 0개, NPU 세션 없이 CPU로 정상으로 답했다. 안 주면 `--compute cpu`여도 NPU 세션을 연다. 그래서 CPU로 띄울 때는 늘 넣는다(비교와 설정의 CPU 모두).
- 이제 비교 한 번에 NPU를 여는 횟수가 줄고, NPU가 멈춰도 CPU로는 쓸 수 있을 것으로 본다(멈춘 상태에서는 시험하지 않음).
- 4482828로 비교 5번 연속 통과. NPU가 처음에 왜 멈췄는지는 여전히 확정하지 못했다.
