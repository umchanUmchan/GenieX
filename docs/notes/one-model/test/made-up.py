# python3 made-up.py <port> <variant> <name> [max_tokens]: asks about things that exist and that do not. Answers are read by a person.
import json,sys,os,time,math,urllib.request
from concurrent.futures import ThreadPoolExecutor
H=os.path.dirname(os.path.abspath(__file__)); port,var,name=sys.argv[1:4]; mx=int(sys.argv[4]) if len(sys.argv)>4 else 60
D=json.load(open(H+'/'+os.environ.get('SET','facts-real-or-not')+'.json')); V=json.load(open(H+'/variants.json'))[var]
op=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def ask(x):
    kind,q=x; b={'messages':[{'role':'system','content':V.get('system')}]*bool(V.get('system'))+V.get('shots',[])+[{'role':'user','content':q}],'temperature':float(os.environ.get('HEAT',0)),'seed':17,'max_tokens':mx+V.get('think',0),'reasoning_format':'deepseek','chat_template_kwargs':{'enable_thinking':bool(V.get('think'))}}
    if V.get('think'): b['thinking_budget_tokens']=V['think']
    else: b['logprobs']=True
    r=json.load(op.open(urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions',json.dumps(b).encode(),{'content-type':'application/json'}),timeout=600))
    c=r['choices'][0]; lp=[t['logprob'] for t in (c.get('logprobs') or {}).get('content',[])]
    return {'kind':kind,'q':q,'a':c['message']['content'],'lp':[round(l,3) for l in lp],'made':r['usage']['completion_tokens']}
t=time.time(); out=list(ThreadPoolExecutor(6).map(ask,[(k,q) for k in D for q in D[k][int(os.environ.get("FROM",0))::int(os.environ.get("STEP",1))]]))
json.dump(out,open(f'/tmp/om/out/{name}.json','w'),ensure_ascii=False,indent=0)
print(name,round(time.time()-t),'s',sum(o['made'] for o in out),'tok')
for o in out: print(o['kind'],'|',o['q'][:22],'|',' '.join(o['a'].split())[:105])
