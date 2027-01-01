import sys,json,time,numpy as np,urllib.request,random
P=json.load(open('<work>/w/t/passages.json')); Q=json.load(open('<work>/w/t/qt.json'))
name,backend=sys.argv[1],sys.argv[2]; N=int(sys.argv[3])
tgt=[i for i,p in enumerate(P) if '/' not in p['doc']]; oth=[i for i,p in enumerate(P) if '/' in p['doc']]
random.Random(1).shuffle(oth); idx=tgt+oth[:N]
F={'eg':(lambda q:f'task: search result | query: {q}', lambda p:f"title: {p['title']} | text: {p['head']}\n{p['body']}"),
 'egqa':(lambda q:f'task: question answering | query: {q}', lambda p:f"title: {p['title']} | text: {p['head']}\n{p['body']}"),
 'egt':(lambda q:f'task: search result | query: {q}', lambda p:f"title: {p['title']} {p['head']} | text: {p['body']}"),
 'qwen':(lambda q:f'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:{q}', lambda p:f"{p['title']} {p['head']}\n{p['body']}"),
 'e5':(lambda q:f'query: {q}', lambda p:f"passage: {p['title']} {p['head']}\n{p['body']}"),
 'nomic':(lambda q:f'search_query: {q}', lambda p:f"search_document: {p['title']} {p['head']}\n{p['body']}"),
 'raw':(lambda q:q, lambda p:f"{p['title']} {p['head']}\n{p['body']}")}
fq,fd=F[sys.argv[4]]
if backend.startswith('http'):
    def enc(xs):
        r=urllib.request.Request(backend+'/v1/embeddings',json.dumps({'input':xs}).encode(),{'content-type':'application/json'})
        d=json.load(urllib.request.urlopen(r,timeout=600)); return np.array([x['embedding'] for x in d['data']],dtype=np.float32),d['usage']['prompt_tokens']
else:
    import onnxruntime as ort; from tokenizers import Tokenizer
    d,m=backend.split(','); tk=Tokenizer.from_file(d+'/tokenizer.json'); tk.enable_truncation(512); tk.enable_padding(pad_id=1,pad_token='<pad>')
    o=ort.SessionOptions(); o.intra_op_num_threads=4; s=ort.InferenceSession(m,o,providers=['CPUExecutionProvider']); names={i.name for i in s.get_inputs()}
    def enc(xs):
        e=tk.encode_batch(xs); ids=np.array([x.ids for x in e]); am=np.array([x.attention_mask for x in e])
        f={'input_ids':ids,'attention_mask':am}
        if 'token_type_ids' in names: f['token_type_ids']=np.zeros_like(ids)
        h=s.run(None,f)[0]; v=(h*am[...,None]).sum(1)/am.sum(1,keepdims=True); return v.astype(np.float32),int(am.sum())
def nrm(v): return v/np.linalg.norm(v,axis=1,keepdims=True)
order=sorted(range(len(idx)),key=lambda i:len(P[idx[i]]['body'])); 
t=time.time(); D=None; tok=0; B=16
for a in range(0,len(order),B):
    b=order[a:a+B]; v,n=enc([fd(P[idx[i]])[:3500] for i in b]); tok+=n
    if D is None: D=np.zeros((len(idx),v.shape[1]),np.float32)
    D[b]=v
dt=time.time()-t; lat=[]
QV=[]
for q in Q:
    a=time.time(); v,_=enc([fq(q[2])]); lat.append(time.time()-a); QV.append(v[0])
np.savez(f'<work>/w/t/e-{name}.npz',idx=np.array(idx),D=nrm(D),Q=nrm(np.array(QV)))
print(f"{name}: {len(idx)} passages {tok} tok {dt:.1f}s {tok/dt:.0f} tok/s {len(idx)/dt:.1f} p/s | query {np.median(lat)*1000:.0f} ms | dim {D.shape[1]}")
