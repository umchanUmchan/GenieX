# python3 folder-build.py <embedding port> <out.json>: picks the passages for each folder question once, so every model reads the same ones.
import json,re,sys,math,random,urllib.request,numpy as np
from collections import Counter,defaultdict
R='docs/notes/'; T=R+'my-docs-search/test/'
P=[]; doc=title=head=None
for l in open(T+'folder.txt'):
    l=l.rstrip('\n')
    if l.startswith('@@'): a,title=l[2:].strip().split(' | ',1); doc=a.rsplit('.',1)[0]
    elif l.startswith('# '): P.append(dict(doc=doc,title=title,head=l[2:],body=''))
    elif l.strip():
        if not P or P[-1]['doc']!=doc: P.append(dict(doc=doc,title=title,head='',body=''))
        P[-1]['body']=(P[-1]['body']+'\n'+l).strip()
D=json.load(open(R+'doc-attach/test/data.json'))
for k,v in D['passages'].items(): P+=[dict(doc=k,title=p['title'],head=p['head'],body=p['text']) for p in v]
print(len(P),'passages')
op=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def enc(xs): return np.array([x['embedding'] for x in json.load(op.open(urllib.request.Request(f'http://127.0.0.1:{sys.argv[1]}/v1/embeddings',json.dumps({'input':xs}).encode(),{'content-type':'application/json'})))['data']],np.float32)
def grams(t): return [w[i:i+2] for w in re.findall(r'[가-힣]+|[a-z]+|\d+',t.lower()) for i in range(max(1,len(w)-1))]
V=np.concatenate([enc([f"title: {p['title']} | text: {p['head']}\n{p['body']}" for p in P[i:i+8]]) for i in range(0,len(P),8)]); V/=np.linalg.norm(V,axis=1,keepdims=True)
tf=[Counter(grams(p['title']+' '+p['head']+' '+p['body'])) for p in P]; L=np.array([sum(t.values()) for t in tf]); df=Counter(w for t in tf for w in t)
def bm(q): return np.array([sum(math.log(1+(len(P)-df[w]+.5)/(df[w]+.5))*t[w]*2.2/(t[w]+1.2*(.25+.75*l/L.mean())) for w in set(grams(q)) if w in t) for t,l in zip(tf,L)])
size=lambda p: len((p['title']+p['head']+p['body']).encode())/3+8
qs=[]
for f in('e2v-dev','e2v-rest','e2v-new'):
    for l in open(T+f+'.jsonl'): x=json.loads(l); qs.append((x['kind'],x['doc'],x['q']))
yes=[q for q in qs if 'none' not in q[0]]; no=[q for q in qs if 'none' in q[0]]
r=random.Random(11); pick=r.sample(yes,26)+r.sample(no,14); out=[]
for kind,d,q in pick:
    b=bm(q); v=V@(lambda e:e/np.linalg.norm(e))(enc([f'task: search result | query: {q}'])[0]); order=list(np.argsort(-v)); j=int(np.argmax(b))
    if b[j]>0 and j not in order[:3]: order.remove(j); order.insert(2,j)
    room=900; sh=[]
    for a,j in enumerate(order[:8]):
        if a and size(P[j])>room: continue
        room-=size(P[j]); sh.append(P[j])
    out.append(dict(kind=kind,doc=d,q=q,shown=sh,hasdoc=any(p['doc']==d for p in sh)))
json.dump(out,open(sys.argv[2],'w'),ensure_ascii=False,indent=1); print(len(out),'questions; right document shown',sum(o['hasdoc'] for o in out[:26]),'/26')
