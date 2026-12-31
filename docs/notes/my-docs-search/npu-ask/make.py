import json,re
exec(open('<work>/w/ask/answers.py',encoding='utf8').read())
H=json.load(open('<work>/w/hits.json',encoding='utf8'))
old={x['q']:x['answer'] for x in json.load(open('docs/notes/doc-attach/test/data.json',encoding='utf8'))['qa']}
SEEN=["납기를","손님이","재택할","고양이","접시에","쌍꺼풀","수업에","왜 아무도","13월","출산하면","물건이 늦","사진이 흐","책상 살","나무가 밤"]
out=[];c={}
for h in H:
    k=h['kind']
    if k not in('syn','ke','old','none') or not re.search('[가-힣]',h['q']): continue
    ok=None
    if k in('syn','ke'):
        m=[v for a,v in A.items() if h['q'].startswith(a)]; assert len(m)==1,(h['q'],m); ok=m[0]
    if k=='old': ok=old[h['q']]
    if ok and h['at']<0: print('not found',h['q']); continue
    p=h['prompt']; inner=p[p.index('<문서>\n')+5:p.index('\n</문서>')]
    blocks=re.split(r'\n\n(?=\[\d+\] )',inner)
    assert len(blocks)==len(h['files']),(h['q'],len(blocks),len(h['files']))
    assert '<문서>\n'+'\n\n'.join(blocks)+'\n</문서>\n\n질문: '+h['q']+'\n\n'==p[:p.rindex('\n\n')+2],h['q']
    c[k]=c.get(k,0)+1
    s='A' if any(h['q'].startswith(x) for x in SEEN) else 'AB'[c[k]%2]
    if k=='old':
        if c[k]>16: continue
    out.append(dict(set=s,kind=k,q=h['q'],doc=h['doc'],at=h['at'],files=h['files'],ok=ok,system=h['system'],prompt=p,blocks=blocks))
json.dump(out,open('<work>/w/ask/questions.json','w',encoding='utf8'),ensure_ascii=False)
for s in 'AB':
    x=[o for o in out if o['set']==s]; print(s,len(x),{k:sum(o['kind']==k for o in x) for k in('syn','ke','old','none')},'answer first',sum(o['at']==0 for o in x),'in 3',sum(0<=o['at']<3 for o in x),'of',sum(bool(o['ok']) for o in x))
