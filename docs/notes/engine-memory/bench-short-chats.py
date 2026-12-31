import json,subprocess,time,urllib.request,sys
d=json.load(open('/tmp/st/dell/data.json')); L='/tmp/st/lbuild/bin/llama-server'
model,ctx,port,n=sys.argv[1],sys.argv[2],sys.argv[3],int(sys.argv[4]); limits=sys.argv[5:]
def anon(p): return round(int(open(f'/proc/{p}/status').read().split('RssAnon:')[1].split()[0])/1024)
def ask(h,q,m):
    b={'messages':h+[{'role':'user','content':q}],'max_tokens':m,'temperature':0,'reasoning_format':'deepseek','chat_template_kwargs':{'enable_thinking':False}}
    r=json.load(urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions',json.dumps(b).encode(),{'content-type':'application/json'})))
    t=r['timings']; return r['choices'][0]['message'].get('content') or '', t.get('prompt_n'), t.get('cache_n'), round(t.get('prompt_ms',0))
def doc(i,c=6):
    k=['contract','report','handbook','textbook','english'][i%5]; P=d['passages'][k]
    return f'{i}번 문서\n'+'\n\n'.join(x['text'] for x in (P[i%len(P):]+P)[:c])
def turn(h,q,m=48):
    a,pn,cn,ms=ask(h,q,m); h2=h+[{'role':'user','content':q},{'role':'assistant','content':a}]
    ra=ask(h2,'.',0); return h2,(pn,cn,ms),ra[1:]
for lim in limits:
    extra=[] if lim=='default' else ['--cache-ram',lim]
    p=subprocess.Popen([L,'-m',f'/tmp/st/models/{model}.gguf','--host','127.0.0.1','--port',port,'-c',ctx,'-b','512','-ngl','0','--device','none','--metrics']+extra,stdout=subprocess.DEVNULL,stderr=open(f'/tmp/st/cram/{model}-{lim}.log','w'))
    try:
        for _ in range(120):
            try: urllib.request.urlopen(f'http://127.0.0.1:{port}/health'); break
            except Exception: time.sleep(.5)
        out={'limit':lim,'mem':[anon(p.pid)]}
        A,q1,ra=turn([],doc(0)+'\n요약하세요.'); A,q2,_=turn(A,'한 문장으로 줄이세요.')
        out['follow-up (read, reused, ms)']=q2
        B,_,_=turn([],doc(1)+'\n요약하세요.'); 
        A,back,_=turn(A,'가장 중요한 숫자는?'); out['back after 1 other chat']=back
        B2,_,_=turn([],doc(2)+'\n요약하세요.'); C,_,_=turn([],doc(3)+'\n요약하세요.'); D,_,_=turn([],doc(4)+'\n요약하세요.')
        A,back,_=turn(A,'다시 말해 주세요.'); out['back after 3 more chats']=back
        out['mem'].append(anon(p.pid)); peak=0
        for i in range(5,n):
            turn([],doc(i)+'\n요약하세요.',1); peak=max(peak,anon(p.pid))
            if i%5==4: out['mem'].append(anon(p.pid))
        X,_,_=turn([],doc(99)+'\n요약하세요.'); X,f,_=turn(X,'한 문장으로 줄이세요.'); out['follow-up at the end']=f
        out['peak']=peak
        print(json.dumps(out,ensure_ascii=False),flush=True)
    finally: p.kill(); p.wait()
