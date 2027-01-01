from ev import *
for f in sys.argv[1:]:
    z=np.load(f'e-{f}.npz'); idx=z['idx']; S=z['Q']@z['D'].T
    top=S.max(1); a=np.array([q[0]!='none' for q in Q]); g=np.array([max((S[i][[k for k,j in enumerate(idx) if j in G[i]]]),default=0) for i in range(len(Q))])
    print(f,'답 있음 최고점 5/25/50%:',np.percentile(top[a],[5,25,50]).round(3),'| 답 없음 25/50/75/max:',np.percentile(top[~a],[25,50,75,100]).round(3))
    for t in np.percentile(top[a],[2,5,10]): print('   기준',round(t,3),'없는 질문 걸러냄',int((top[~a]<t).sum()),'/',(~a).sum(),' 있는 질문 잃음',int((top[a]<t).sum()),'/',a.sum())
    print('   ',[(q[2],P[idx[S[i].argmax()]]['doc'],round(float(top[i]),2)) for i,q in enumerate(Q) if q[0]=='none'][:15])
