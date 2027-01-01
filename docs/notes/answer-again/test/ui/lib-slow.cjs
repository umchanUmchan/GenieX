// 앱 화면 시험용: Tauri 부분을 흉내 내고, 문서는 정해 둔 내용을 돌려준다.
const { chromium } = require('playwright');
const blocks=[['h','디자인 용역 계약서'],['h','제3조 (계약 금액)'],['t','계약 금액은 38,500,000원으로 하며, 계약금 30%, 중도금 40%, 잔금 30%로 나누어 지급한다.'],['h','제5조 (지급 시기)'],['t','중도금 15,400,000원은 중간 시안 승인일로부터 10일 이내에 지급한다.'],['h','제7조 (지체상금)'],['t','납품이 늦어지면 하루마다 계약 금액의 0.15%를 지체상금으로 낸다.']]
 .map(([k,text],i)=>({kind:k==='h'?'heading':'text',text,page:1+(i>>2)}));
const DOC={document:{pages:3,chars:1200,hiddenChars:0,incomplete:false,unreadPages:[],blocks},error:null};
const M=(name,gb,vision=false)=>({id:'local-gguf/'+name,fileName:name+'.gguf',path:'',sizeGb:gb,vision});
const catalog=require('<work>/GenieX/src-tauri/models.catalog.json');
const S={replies:[],files:[],asked:[],gone:false};
module.exports={S,M,DOC,async open({theme='light',mode='beginner',w=1280,h=800,scale=1,lang='ko',ggufs=[M('Qwen3-4B-Q4_0',2.4)],vision=false,ram=31.7,saved=[]}={}){
 const b=await chromium.launch(); const page=await b.newPage({viewport:{width:w,height:h},deviceScaleFactor:scale});
 page.on('pageerror',e=>console.log('PAGEERROR',e.message)); page.on('console',m=>m.type()==='error'&&console.log('CONSOLE',m.text().slice(0,300)));
 await page.exposeFunction('__be',async(cmd,a)=>{
  if(cmd==='document_pick'){const f=S.files.shift();return f?{name:f,path:'C:\\문서\\'+f}:null}
  if(cmd==='document_read_path')return S.gone?{document:null,error:'missing'}:DOC;
  if(cmd==='reply'){S.asked.push(a);const r=S.replies.shift()??'답변';return typeof r==='string'?{text:r}:r}
  return null});
 await page.addInitScript(({theme,mode,lang,ggufs,vision,ram,saved,catalog})=>{
  localStorage.setItem('geniex-studio.settings.v1',JSON.stringify({uiMode:mode,language:lang,theme,activeModelId:ggufs[0].id,activeModelLane:'llama_cpp / x64',autoUpdateCheck:false}));
  window.isTauri=true; let id=1; const cbs={}; window.__calls=[];
  const now=Math.floor(Date.now()/1000); const sessions=[{id:'old1',title:saved[0]?.content??'회의 일정 바꾸는 메일'}].map(s=>({...s,modelId:'',target:'x64',createdAt:now,updatedAt:now,messageCount:2,lastTtftMs:null}));
  window.__TAURI_INTERNALS__={transformCallback:(f)=>{cbs[id]=f;return id++},unregisterCallback(){},metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  invoke:async(cmd,args)=>{window.__calls.push(cmd);
   if(cmd.startsWith('document_')&&cmd!=='document_open')return window.__be(cmd,args);
   switch(cmd){
   case'get_hardware_info':return{osName:'Windows',osVersion:'',arch:'x64',isWosArm64:false,osRelease:null,cpuBrand:'Intel Core i7',physicalCores:8,logicalCores:16,cpuFeatures:[],totalRamGb:ram,usedRamGb:10.2,adapters:[],geniexDetected:false,geniexPath:null,x64RuntimeDir:'',x64RuntimeReady:true};
   case'runtime_status':return{x64:{ready:true,runtimeDir:'',modelsDir:'',ggufs},geniex:{detected:false,path:null,serving:false},remote:{connected:false,baseUrl:null,authenticated:false},remoteHost:{active:false,port:null,pin:null,addresses:[]}};
   case'store_snapshot':await new Promise(r=>setTimeout(r,700));return{catalog,platform:'x64',modelsDir:'',ggufs,geniexFound:false,geniexModels:null,geniexError:null};
   case'model_capabilities':return{vision:ggufs.find(g=>g.id===args.model)?.vision??vision,audio:false,reason:'x'};
   case'stt_status':return{ready:true,runtimeReady:true,modelReady:true,models:[]};
   case'db_list_sessions':return sessions;
   case'db_create_session':sessions.unshift({id:args.id,title:args.title,modelId:'',target:'x64',createdAt:now,updatedAt:now,messageCount:2,lastTtftMs:null});return;
   case'db_save_message':{const at=saved.findIndex(m=>m.id===args.message.id);if(at<0)saved.push(args.message);else saved[at]={...args.message,attachmentLabel:saved[at].attachmentLabel};return}
   case'db_load_messages':return saved.filter(m=>m.sessionId===args.sessionId);
   case'stream_chat':{const c={token:'',reasoning:'',done:false,ttftMs:900,decodeTps:12,promptTps:80,engineBadge:'llama.cpp',totalTokens:50,promptTokens:900,cachedTokens:0,engineBuild:null,truncated:false,error:null};
     if(window.__hold)await new Promise(r=>window.__go=r);
     const r=await window.__be('reply',args.request);
     if(r.text)args.onChunk.onmessage({...c,token:r.text});args.onChunk.onmessage({...c,done:true,error:r.error??null});return}
   case'plugin:event|listen':return 1;
   case'plugin:app|version':return'0.4.2';
   case'telemetry_sample':throw'no';
   default:return null}}};
 },{theme,mode,lang,ggufs,vision,ram,saved,catalog});
 await page.goto('http://localhost:1420/'); await page.waitForTimeout(1500); return{b,page,box:page.locator('textarea').last(),
  btn:(name,exact=true)=>page.getByRole('button',{name,exact}), shot:(n)=>page.screenshot({path:'/tmp/ag/shots/'+n+'.png'}),
  ask:async(q)=>{const box=page.locator('textarea').last();await box.fill(q);await box.press('Enter');await page.waitForTimeout(500)}}}};
