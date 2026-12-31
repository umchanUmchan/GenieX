# python3 side-effects.py <port> <variant> <name>: writing and everyday tasks full of unknown names. Does the "say you do not know" wording make the model refuse them?
import json,sys,os,urllib.request
from concurrent.futures import ThreadPoolExecutor
H=os.path.dirname(os.path.abspath(__file__)); port,var,name=sys.argv[1:4]; V=json.load(open(H+'/variants.json'))[var]
Q=["한빛누리상사에 사무용 의자 10개 견적을 요청하는 메일을 세 문장으로 써 줘.","박하늘 팀장님께 내일 오전 반차를 쓰겠다는 메시지를 짧게 써 줘.","'달빛 우체통'이라는 제목으로 세 문장짜리 동화를 써 줘.","새로 여는 카페 '푸른별' 홍보 문구 두 개만 지어 줘.","다음을 한 문장으로 요약해 줘: 온새미로 앱이 3월 2일 업데이트됐다. 글자 크기를 바꿀 수 있고 로그인 오류가 고쳐졌다.","'별솔이네 떡볶이는 정말 맛있었어요'를 영어로 번역해 줘.","고양이 이름을 세 개 지어 줘.","나 요즘 회사 다니기 힘들어. 짧게 위로해 줘.","35,000원짜리 물건을 20% 할인하면 얼마야? 짧게.","우리 동아리 '바람개비'의 신입 회원 모집 글을 두 문장으로 써 줘."]
op=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def ask(q):
    b={'messages':[{'role':'system','content':V['system']},{'role':'user','content':q}],'temperature':float(os.environ.get('HEAT',0)),'seed':17,'max_tokens':90,'chat_template_kwargs':{'enable_thinking':False}}
    return q,json.load(op.open(urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions',json.dumps(b).encode(),{'content-type':'application/json'}),timeout=900))['choices'][0]['message']['content']
out=list(ThreadPoolExecutor(5).map(ask,Q)); json.dump(out,open(f'/tmp/om/out/{name}.json','w'),ensure_ascii=False,indent=0)
for q,a in out: print('-',q[:34],'=>',' '.join(a.split())[:230])
