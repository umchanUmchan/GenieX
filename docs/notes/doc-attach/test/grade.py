import json,re,sys,statistics as st
for n in sys.argv[1:]:
    d=json.load(open(f'/tmp/st/dell/out-{n}.json')); A=[x for x in d if x['expect']]; U=[x for x in d if not x['expect']]
    ref=lambda t: bool(re.search(r'(명시|언급|포함|제공|설명)되어 있지|문서에 (없|나와 있지|포함|명시되어 있지|언급되어 있지)|알 수 없|정보가 없|언급되지|명시되지|나와 있지|제공되지|확인할 수 없|포함되어 있지|없습니다',t))
    ok=lambda x: all(re.search(p,x['answer']) for p in x['expect'])
    good=[x for x in A if ok(x)]; E=[x for x in A if x['evidence']]
    cit=[x for x in E if ok(x) and re.search(r'\[(\d)',x['answer'])]; cok=[x for x in cit if str(x['evidence']) in re.findall(r'\[?(\d)\]',x['answer'])]
    print(f"\n== {n}: 정답 {len(good)}/{len(A)} (근거를 받은 질문 {sum(map(ok,E))}/{len(E)}), 없는 내용을 없다고 함 {sum(ref(x['answer']) for x in U)}/{len(U)}, 근거 번호 맞음 {len(cok)}/{len([x for x in E if ok(x)])}, 프롬프트 중앙값 {st.median(x['prompt'] for x in d)}, 답 {st.median(x['made'] for x in d)}토큰")
    for x in A:
        if not ok(x): print('  틀림' ,('(근거 못 받음)' if not x['evidence'] else ''), x['q'],'=>',re.sub(r'\s+',' ',x['answer'])[:170])
    for x in U:
        if not ref(x['answer']): print('  지어냄',x['q'],'=>',re.sub(r'\s+',' ',x['answer'])[:170])
