import json,sys
for l in list(open(sys.argv[1]))[int(sys.argv[2]) if len(sys.argv)>2 else 0:]:
    d=json.loads(l); print(d['kind'],d['doc'],'|',d['q'],d['src'][:3])
    for k,v in d['a'].items(): print('   ',k,v[1],v[0].replace('\n',' ')[:170])
