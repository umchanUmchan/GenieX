import json,re,numpy as np,sys,math
from collections import Counter,defaultdict
P=json.load(open('passages.json')); Q=json.load(open('qt.json'))
def gold(q):
    c,d,_,ev,_=q
    return {i for i,p in enumerate(P) if p['doc']==d and re.search(ev if '|' in ev else re.escape(ev),p['head']+' '+p['body'])}
G=[gold(q) if q[0]!='none' else set() for q in Q]
class BM:
    def __init__(s,idx):
        s.idx=list(idx); s.post=defaultdict(list); s.len=[]
        for j,i in enumerate(s.idx):
            t=P[i]['terms']; s.len.append(len(t))
            for w,f in Counter(t).items(): s.post[w].append((j,f))
        s.len=np.array(s.len); s.avg=s.len.mean()
    def score(s,terms):
        o=np.zeros(len(s.idx)); n=len(s.idx)
        for w in set(terms):
            p=s.post.get(w)
            if not p: continue
            r=math.log(1+(n-len(p)+.5)/(len(p)+.5))
            for j,f in p: o[j]+=r*f*2.2/(f+1.2*(.25+.75*s.len[j]/s.avg))
        return o
def rank(sc): return np.argsort(-sc,kind='stable')
def rrf(ss,k=60,w=None):
    o=np.zeros(len(ss[0]))
    for a,s in enumerate(ss):
        r=np.empty(len(s)); r[rank(s)]=np.arange(len(s)); m=(s>0) if a==0 else np.ones(len(s),bool)
        o+=(w[a] if w else 1)*m/(k+1+r)
    return o
def nrm(s): 
    a=np.sort(s)[::-1]; hi=a[0]; lo=a[min(99,len(a)-1)]; return np.clip((s-lo)/(hi-lo+1e-9),0,1)
CATS=['old','syn','short','kw','ke','ek']
def table(name,f,idx,ks=(1,3,5)):
    idx=list(idx); hit={c:[0]*len(ks) for c in CATS}; cnt=Counter(); miss=[]
    for qi,q in enumerate(Q):
        if q[0]=='none': continue
        r=rank(f(qi))[:max(ks)]; g=G[qi]; pos=next((n for n,j in enumerate(r) if idx[j] in g),99); cnt[q[0]]+=1
        for a,k in enumerate(ks): hit[q[0]][a]+=pos<k
        if pos>=5: miss.append((q[0],q[2]))
    tot=[sum(hit[c][a] for c in CATS) for a in range(len(ks))]
    print(f"{name:26s} top1/3/5 {tot[0]:3d}/{tot[1]:3d}/{tot[2]:3d} of {sum(cnt.values())} | top5 "+' '.join(f"{c} {hit[c][-1]}/{cnt[c]}" for c in CATS)); return miss
