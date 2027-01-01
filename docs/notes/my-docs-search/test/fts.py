import json,sqlite3,time,os,numpy as np
P=json.load(open('passages.json')); Q=json.load(open('qt.json'))
if os.path.exists('t.db'): os.remove('t.db')
c=sqlite3.connect('t.db'); print(sqlite3.sqlite_version)
c.execute("create table p(id integer primary key, doc text, head text, body text, vec blob)")
c.execute("create virtual table f using fts5(t, content='', contentless_delete=1, detail=none, tokenize='unicode61')")
t=time.time(); v=np.random.randint(-127,127,(len(P),256),dtype=np.int8)
with c:
    c.executemany("insert into p values(?,?,?,?,?)",((i,p['doc'],p['head'],p['body'],v[i].tobytes()) for i,p in enumerate(P)))
    c.executemany("insert into f(rowid,t) values(?,?)",((i,' '.join(p['terms'])) for i,p in enumerate(P)))
print('build',round(time.time()-t,2),'s; db MB',round(os.path.getsize('t.db')/1e6,1), 'text MB', round(sum(len((p['head']+p['body']).encode()) for p in P)/1e6,1))
L=[]
for q in Q:
    a=time.time(); m=' OR '.join('"'+w.replace('"','')+'"' for w in set(q[4])); r=c.execute("select rowid,bm25(f) from f where f match ? order by bm25(f) limit 50",(m,)).fetchall(); L.append(time.time()-a)
print('fts query ms median',np.median(L)*1000,'max',max(L)*1000)
a=time.time(); D=np.frombuffer(b''.join(r[0] for r in c.execute('select vec from p order by id')),np.int8).reshape(-1,256); print('load vecs ms',(time.time()-a)*1000)
F=D.astype(np.float32); q=np.random.rand(256).astype(np.float32)
a=time.time(); 
for _ in range(20): s=F@q; np.argpartition(-s,50)[:50]
print('vector search ms',(time.time()-a)/20*1000, 'MB int8',D.nbytes/1e6)
