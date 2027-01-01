from ev import *
def go(f,N):
    z=np.load(f'e-{f}.npz'); idx=list(z['idx'][:118+N]); D=z['D'][:118+N]; QV=z['Q']; bm=BM(idx); h=Counter(); c8=Counter()
    for qi,q in enumerate(Q):
        if q[0]=='none': continue
        b=bm.score(q[4]); v=D@QV[qi]; o=v.copy(); top=rank(v); j=rank(b)[0]
        if b[j]>0: o[j]=max(o[j],v[top[2]]+1e-6)
        r=rank(o)[:8]; pos=next((a for a,j in enumerate(r) if idx[j] in G[qi]),99)
        for k in(1,3,5,8): h[k]+=pos<k
        c8[q[0]]+=pos<8
    print(f"{f:9s} +{N}: @1 {h[1]} @3 {h[3]} @5 {h[5]} @8 {h[8]} | @8 {dict(c8)}")
for f,N in [(a.split(':')[0],int(a.split(':')[1])) for a in sys.argv[1:]]: go(f,N)
