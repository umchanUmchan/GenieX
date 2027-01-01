# TICKET#28: Gemma 4의 라이선스와 토큰 안내가 옛 내용임

> (2026-12-31 정리) 아래의 "병합 전"은 지난 상태입니다. PR 36 병합됨(GitHub에서 확인).

- 상태: 고침. 초안 PR 36, 병합 전 (2026-12-30)
- 발견: 2026-12-29, HP에서 사진 모델 후보를 조사하다가. main `fb88e2a`
- 영향: 모델 목록의 Gemma 4 E2B, 26B. 내려받기는 되지만 안내가 사실과 다름

## 증상
| 앱의 안내 | 지금 Hugging Face |
|---|---|
| 허락이 필요한 저장소라 라이선스에 동의하고 HF_TOKEN을 넣어야 함 | 두 저장소 모두 `gated: false`. E2B는 토큰 없이 접근됨 (HTTP 200) |
| Gemma Terms of Use, 조건이 있는 라이선스 | Apache-2.0 |

## 원인
- `src-tauri/models.catalog.json`: 두 항목의 `"gated": true`와 설명 글
- `src/lib/license.ts`: 이름에 gemma가 있으면 모두 옛 "Gemma Terms of Use"로 표시

## 수정 방향
- 두 항목에서 `gated`를 빼고 설명을 고침
- Gemma 4는 Apache-2.0으로 표시. Gemma 3 이하는 지금 안내를 유지

## 고친 방법 (PR 36)
- 두 항목에서 `gated`와 토큰 안내를 뺐다.
- `license.ts`에 "gemma 4"만 Apache-2.0으로 보는 규칙을 Gemma 규칙 앞에 넣었다. "gemma-3-4b"처럼 4B 크기인 이름은 걸리지 않으며, 시험으로 확인했다.
