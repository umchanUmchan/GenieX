# TICKET#28: ARM64용 Python 3.11에서 AI Hub 도구 설치가 실패함

> (2026-12-31 정리) 아래의 "병합 전"은 지난 상태입니다. PR 32 병합됨(GitHub에서 확인).

- 발견: 2026-12-29, 스냅드래곤 노트북, Cloud_Jobs.qai의 "Set up client" (AI Hub Store의 설치도 같은 코드)
- 상태: 고침. 브랜치 `fix/arm64-python-setup` (63b191e), 병합 전. 고친 앱에서 ARM64 Python 3.11로 26초 만에 설치되는 것을 확인함
- 사용자에게 주는 영향: ARM64용 Python 3.11만 있는 스냅드래곤 PC에서는 AI Hub Store와 모델 변환을 쓸 수 없다. 이 노트북은 앱이 x64용 3.10을 골라서 겪지 않는다.

## 증상
설치가 15초쯤 뒤 멈추고 아래처럼 끝나는 긴 오류가 나온다. 다시 눌러도 같다.

`error: Unable to find a compatible Visual Studio installation. ... ERROR: Failed building wheel for PyYAML`

## 원인
- 설치하는 `qai_hub_models_cli` 0.70.0이 PyYAML을 쓴다.
- PyYAML은 ARM64 Windows용으로 3.12부터만 미리 만든 파일을 준다. 3.11에서는 pip이 직접 만들려 하고, 그때 Visual Studio가 필요하다.

## 고친 방법
설치할 때 `PYYAML_FORCE_LIBYAML=0`을 준다. PyYAML의 선택 부품(C로 만든 빠른 부분)을 빼고 만들라는 뜻이라 Visual Studio가 필요 없다. 미리 만든 파일이 있는 PC에서는 달라지는 것이 없다.

## 다시 겪지 않으려면
전에 "두 Python 모두 미리 만든 파일만으로 설치된다"고 본 것은 틀렸다. 설치 없이 조회할 때 `--only-binary`를 주면 pip이 조용히 옛 버전(0.67.0)을 고른다. 조회 결과의 버전 번호까지 봐야 한다.
