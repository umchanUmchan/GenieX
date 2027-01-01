# "내 문서" 시험 파일
- `folder.txt` 만든 문서 17개, `queries.txt` 질문 98개, `none.txt` 문서에 없는 질문 15개. 나머지 문서와 질문은 `../../doc-attach/test/`.
- `emb.py` 문단과 질문을 벡터로 바꾸기, `sub.py` 추천 방식(뜻 순서 + 단어 1등을 셋째 자리) 채점, `r2.py` 합치는 방법 비교, `dims.py` 벡터 크기, `none.py` 유사도 기준, `fts.py` SQLite 속도, `perf2.sh` 엔진 속도와 메모리.
- `e2e.py`, `e2v.py` Qwen3 4B에게 답하게 하기. 결과: `e2e-v1.jsonl`(기본 문구), `e2v-*.jsonl`(v4 = 문서 이름으로 답을 시작하는 문구).
- 클라우드 작업 폴더의 경로가 적혀 있어 그대로는 돌지 않는다. 섞은 문서(LibreOffice 한국어 도움말, konlpy 법률 글)와 모델 파일은 넣지 않았다.
