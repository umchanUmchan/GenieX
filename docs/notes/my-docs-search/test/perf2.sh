cd <work>/w
D=$1; name=$2; model=$3; th=$4; shift 4
s=$(date +%s%N)
nohup $D/llama-server -m $model --embedding --port 8103 -t $th -c 512 -b 512 -ub 512 -np 1 "$@" > srv-8103.log 2>&1 &
until curl -sf localhost:8103/health >/dev/null; do sleep 0.1; done; e=$(( ($(date +%s%N)-s)/1000000 ))
python3 - "$D $name t=$th $*" $e <<'P'
import sys,json,time,urllib.request,subprocess,re
P=json.load(open('<work>/w/t/passages.json'))[200:328]
def e(xs):
    r=urllib.request.Request('http://localhost:8103/v1/embeddings',json.dumps({'input':xs}).encode(),{'content-type':'application/json'}); return json.load(urllib.request.urlopen(r))['usage']['prompt_tokens']
e(['a']); t=time.time(); n=0
for a in range(0,len(P),16): n+=e([(p['title']+' '+p['head']+'\n'+p['body'])[:800] for p in P[a:a+16]])
d=time.time()-t; q=[]
for i in range(10): a=time.time(); e(['task: search result | query: 노트북을 잃어버리면 어떻게 해야 하나요?']); q.append(time.time()-a)
pid=subprocess.run("pgrep -f 'port 8103'",shell=True,capture_output=True,text=True).stdout.split()[0]
s=open(f'/proc/{pid}/status').read(); g=lambda k:int(re.search(k+r':\s+(\d+)',s)[1])//1024
print(f"{sys.argv[1]}: 켜짐 {sys.argv[2]}ms, {n/d:.0f} tok/s, {len(P)/d:.1f} 문단/s, 질문 {sorted(q)[5]*1000:.0f}ms, RSS {g('VmRSS')}MB (파일 {g('RssFile')} 익명 {g('RssAnon')})")
P
pkill -f "port 8103"; sleep 0.5
