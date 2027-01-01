import sys; sys.argv=['e2v.py','8200','/dev/null','0','v4']
src=open('e2v.py').read().split("f=open(out,'w')")[0]; exec(src)
import re
def terms(s):
    o=[]
    for w in re.findall(r'[가-힣]+|[a-z0-9]+',s.lower()):
        o+= [w[k:k+2] for k in range(len(w)-1)] if re.match('[가-힣]',w) else [w]
    return o
def emb(q):
    r=urllib.request.Request('http://localhost:8104/v1/embeddings',json.dumps({'input':[f'task: search result | query: {q}']}).encode(),{'content-type':'application/json'}); v=np.array(json.load(urllib.request.urlopen(r))['data'][0]['embedding'],dtype=np.float32); return v/np.linalg.norm(v)
for q in ['회사 주차장은 한 달에 얼마야? 출장 가서 낸 주차비는?','세탁기에 E4가 떴는데 어떻게 해?']:
    b=bm.score(terms(q)); v=D@emb(q); o=v.copy(); top=rank(v); j=rank(b)[0]
    if b[j]>0: o[j]=max(o[j],v[top[2]]+1e-6)
    sh=[];room=900
    for a,j in enumerate(rank(o)[:8]):
        if a and tok[j]>room: continue
        room-=tok[j]; sh.append(idx[j])
    print(q,[(P[j]['doc'],P[j]['head']) for j in sh][:5])
    body='\n\n'.join(f"[{n+1}] 문서: {P[j]['title']} › {P[j]['head']}\n{P[j]['body']}" for n,j in enumerate(sh))
    msg=[{'role':'system','content':SYS},{'role':'user','content':f'<문서>\n{body}\n</문서>\n\n질문: {q}\n\n'+BASE%V['v4']}]
    r=urllib.request.Request('http://localhost:8200/v1/chat/completions',json.dumps({'messages':msg,'temperature':0,'max_tokens':150,'chat_template_kwargs':{'enable_thinking':False}}).encode(),{'content-type':'application/json'})
    print('  →',json.load(urllib.request.urlopen(r,timeout=300))['choices'][0]['message']['content'],flush=True)
