import json,re,os,zipfile,glob
out='<work>/w/lab/docs'
T='docs/notes/'
def docx(path,title,secs):
    try:
        import docx as D
    except ImportError: return False
    d=D.Document(); d.add_heading(title,0)
    for h,ps in secs:
        if h: d.add_heading(h,1)
        for p in ps:
            if isinstance(p,list):
                t=d.add_table(len(p),len(p[0]))
                for i,r in enumerate(p):
                    for j,c in enumerate(r): t.cell(i,j).text=c
            else: d.add_paragraph(p)
    d.save(path); return True
def md(path,title,secs):
    s='# '+title+'\n\n'
    for h,ps in secs:
        if h: s+='## '+h+'\n\n'
        for p in ps:
            if isinstance(p,list): s+='\n'.join('| '+' | '.join(r)+' |'+('\n|'+'---|'*len(r) if i==0 else '') for i,r in enumerate(p))+'\n\n'
            else: s+=p+'\n\n'
    open(path,'w').write(s)
def put(doc,title,secs,sub):
    os.makedirs(f'{out}/{sub}',exist_ok=True)
    if not docx(f'{out}/{sub}/{doc}.docx',title,secs): md(f'{out}/{sub}/{doc}.md',title,secs)
n=0
for part in open(T+'my-docs-search/test/folder.txt').read().split('@@ ')[1:]:
    head,*lines=part.strip().split('\n'); f,title=[x.strip() for x in head.split('|')]
    secs=[('',[])]
    for l in lines:
        if l.startswith('# '): secs.append((l[2:],[]))
        elif l.startswith('|'):
            r=[c.strip() for c in l.strip('|').split('|')]
            if secs[-1][1] and isinstance(secs[-1][1][-1],list): secs[-1][1][-1].append(r)
            else: secs[-1][1].append([r])
        elif l.strip(): secs[-1][1].append(l)
    put(f.rsplit('.',1)[0],title,secs,'업무'); n+=1
P=json.load(open(T+'doc-attach/test/data.json'))['passages']
for doc,ps in P.items():
    secs=[]
    for p in ps:
        if not secs or secs[-1][0]!=p['head']: secs.append((p['head'],[]))
        for l in p['text'].split('\n'):
            if ' | ' in l:
                r=l.split(' | ')
                if secs[-1][1] and isinstance(secs[-1][1][-1],list) and len(secs[-1][1][-1][0])==len(r): secs[-1][1][-1].append(r)
                else: secs[-1][1].append([r])
            elif l.strip(): secs[-1][1].append(l)
    put(doc,ps[0]['title'],secs,'계약과 규정'); n+=1
for w in glob.glob('<work>/w/kon/*.whl'):
    for x in zipfile.ZipFile(w).namelist():
        if re.search(r'corpus/.+\.txt$',x):
            t=zipfile.ZipFile(w).read(x).decode('utf8','ignore'); os.makedirs(out+'/법률',exist_ok=True)
            open(out+'/법률/'+os.path.basename(x),'w').write(t); n+=1
print(n)
