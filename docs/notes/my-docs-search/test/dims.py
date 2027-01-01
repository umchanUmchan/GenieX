from ev import *
z=np.load('e-eg1.npz'); idx=list(z['idx']); bm=BM(idx); B=[bm.score(q[4]) for q in Q]
def ev1(D,QV,l):
    h=Counter(); 
    for qi,q in enumerate(Q):
        if q[0]=='none': continue
        v=D@QV[qi]; o=v.copy(); top=rank(v); j=rank(B[qi])[0]
        if B[qi][j]>0: o[j]=max(o[j],v[top[2]]+1e-6)
        r=rank(o)[:8]; pos=next((a for a,j in enumerate(r) if idx[j] in G[qi]),99)
        for k in(1,3,5,8): h[k]+=pos<k
    print(l,dict(h))
for d in(768,512,256,128):
    n=lambda x:x[:,:d]/np.linalg.norm(x[:,:d],axis=1,keepdims=True); D,QV=n(z['D']),n(z['Q'])
    ev1(D,QV,f'{d} f32'); s=127/np.abs(D).max(); ev1(np.round(D*s).astype(np.float32),QV,f'{d} int8 ({d}B)')
