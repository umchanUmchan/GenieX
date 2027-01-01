import base64, json, sys, time, urllib.request
URL = "http://127.0.0.1:8092/v1/chat/completions"
INSTR = "Answer in the language of the question. Be clear and do not repeat yourself."
W = {
 "A": '(앞의 사진을 보고 답하세요. 질문이 사진에 관한 것이 아니면 "사진에서 알 수 없습니다."라고만 답하세요.)',
 "B": '(앞의 사진을 보고 답하세요. 질문이 사진 속 대상과 상관없는 것이면 "사진에서 알 수 없습니다."라고만 답하세요.)',
 "C": '(앞의 사진에 대한 질문이면 답하세요. 사진과 상관없는 질문이면 "사진에서 알 수 없습니다."라고만 답하세요.)',
}
PIC = {
 "penguin": ["이 동물은 어디에 살아?", "그 동물의 부리는 무슨 색이야?", "몇 마리야?"],
 "cat": ["이 동물은 어디에서 살아?", "무슨 색이야?", "지금 뭐 하고 있어?"],
 "car": ["바퀴는 몇 개 보여?", "차 색깔이 뭐야?", "왼쪽에는 뭐가 있어?"],
 "table": ["두 번째는?", "우산은 몇 개 팔렸어?", "제일 적게 팔린 건?"],
}
DOC = {
 "penguin": ["납품이 늦으면 어떻게 돼?", "하자 보증 기간은?", "잔금은 언제 줘?"],
 "cat": ["계약 금액은 얼마야?", "누가 운송비를 부담해?", "늦게 갖다주면 벌금 있어?"],
 "car": ["할머니 장례 때 며칠 쉬어?", "퇴직금은 어떻게 계산해?", "연차는 며칠이야?"],
 "table": ["재택근무는 일주일에 몇 번 돼?", "계약은 언제 해지할 수 있어?", "출장비 정산은 언제까지 해?"],
}
def ask(msgs):
    body = json.dumps({"messages": msgs, "temperature": 0, "seed": 11, "max_tokens": 120, "chat_template_kwargs": {"enable_thinking": False}}).encode()
    r = urllib.request.urlopen(urllib.request.Request(URL, body, {"content-type": "application/json"}), timeout=600)
    return json.load(r)["choices"][0]["message"]["content"].strip().replace("\n", " ")
for pic in PIC:
    url = "data:image/jpeg;base64," + base64.b64encode(open(f"/tmp/gx/pics/{pic}.jpg", "rb").read()).decode()
    first = {"role": "user", "content": [{"type": "text", "text": "이 사진에 무엇이 보여?"}, {"type": "image_url", "image_url": {"url": url}}]}
    head = [{"role": "system", "content": INSTR}, first]
    desc = ask(head)
    head.append({"role": "assistant", "content": desc})
    print(pic, "=>", desc[:100], flush=True)
    for k, w in W.items():
        for kind, qs in (("pic", PIC[pic]), ("doc", DOC[pic])):
            for q in qs:
                t = time.time()
                a = ask(head + [{"role": "user", "content": f"{q}\n\n{w}"}])
                print(f"{k} {kind} {pic} | {q} | {a[:90]} | {time.time()-t:.0f}s", flush=True)
