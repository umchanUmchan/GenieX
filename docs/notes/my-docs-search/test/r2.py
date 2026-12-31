from ev import *
def run(f,BUD=900):
    z=np.load(f'e-{f}.npz'); idx=list(z['idx']); D,QV=z['D'],z['Q']; bm=BM(idx)
    B=[bm.score(q[4]) for q in Q]; V=[D@v for v in QV]; tok=[P[i]['tok']+8 for i in idx]
    n=len(idx)
    def wrrf(i,w,k): 
        o=np.zeros(n)
        r=np.empty(n); r[rank(B[i])]=np.arange(n); o+=w*(B[i]>0)/(k+1+r)
        r=np.empty(n); r[rank(V[i])]=np.arange(n); o+=1/(k+1+r); return o
    def z01(s): return (s-s.mean())/(s.std()+1e-9)
    def slots(i,kb):
        rb=[j for j in rank(B[i])[:kb] if B[i][j]>0]; o=V[i].copy(); 
        top=rank(V[i])
        for x,j in enumerate(rb): o[j]=max(o[j],V[i][top[2+x]]+1e-6)   # keyword hits placed after the 2 best by meaning
        return o
    # keyword only when the query has a rare exact token
    def strict(i,w=.5):
        rare=[t for t in set(Q[i][4]) if t in bm.post and len(bm.post[t])<=max(3,n*0.002) and re.match(r'[a-z0-9]',t)]
        o=V[i].copy()
        if rare: s=bm.score(rare); o=o+.15*s/(s.max()+1e-9)
        return o
    M={'vec':lambda i:V[i],'mix.15':lambda i:.15*nrm(B[i])+.85*nrm(V[i]),'mix.3':lambda i:.3*nrm(B[i])+.7*nrm(V[i]),'mix.5':lambda i:.5*nrm(B[i])+.5*nrm(V[i]),
     'z+.2':lambda i:z01(V[i])+.2*z01(B[i]),'wrrf .3 k10':lambda i:wrrf(i,.3,10),'rrf k60':lambda i:wrrf(i,1,60),'slots1':lambda i:slots(i,1),'slots2':lambda i:slots(i,2),'strict':lambda i:strict(i),'strict+slots1':lambda i:np.maximum(strict(i),slots(i,1))}
    print('==',f)
    for name,fn in M.items():
        ks=(1,3,5,8); hit=Counter(); cnt=Counter(); c5=Counter(); bud=0
        for qi,q in enumerate(Q):
            if q[0]=='none': continue
            cnt[q[0]]+=1; r=rank(fn(qi))[:12]; g=G[qi]; pos=next((a for a,j in enumerate(r) if idx[j] in g),99)
            for k in ks: hit[k]+=pos<k
            c5[q[0]]+=pos<5
            room=BUD; got=False
            for a,j in enumerate(r[:8]):
                if a and tok[j]>room: continue
                room-=tok[j]; got|=idx[j] in g
            bud+=got
        print(f"{name:14s} "+' '.join(f"@{k} {hit[k]:3d}" for k in ks)+f" | 8개/900토큰 {bud:3d} | @5 "+' '.join(f"{c} {c5[c]}/{cnt[c]}" for c in CATS))
for f in sys.argv[1:]: run(f)
