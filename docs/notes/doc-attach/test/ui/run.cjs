const { chromium } = require('playwright'); const { execFileSync } = require('child_process'); const fs=require('fs');
const FX='<work>/GenieX/src-tauri/tests/fixtures/documents/';
const read=(f,pw='')=>{const p=Buffer.from(pw),l=Buffer.alloc(4);l.writeUInt32LE(p.length);
 const j=JSON.parse(execFileSync('<work>/GenieX/src-tauri/target/debug/geniex-studio',['--read-document'],{input:Buffer.concat([l,p,fs.readFileSync(f)]),maxBuffer:1e9}).toString());
 return {document:j.Ok??null,error:j.Err??null}};
const S={replies:[],files:[],asked:[]};
const paths={};
module.exports={S,FX,async open({theme='light',mode='beginner',w=1280,h=800,scale=2,lang='ko',model='Qwen/Qwen3-4B-GGUF'}={}){
 const b=await chromium.launch(); const page=await b.newPage({viewport:{width:w,height:h},deviceScaleFactor:scale});
 page.on('pageerror',e=>console.log('PAGEERROR',e.message)); page.on('console',m=>m.type()==='error'&&console.log('CONSOLE',m.text().slice(0,300)));
 await page.exposeFunction('__be',async(cmd,a)=>{
  if(cmd==='document_pick'){const f=S.files.shift();if(!f)return null;paths['C:\\문서\\'+f[0]]=f[1];return{name:f[0],path:'C:\\문서\\'+f[0]}}
  if(cmd==='document_read_path'){if(!paths[a.path])throw new Error('gone');return read(paths[a.path],a.password??'')}
  if(cmd==='document_read_bytes'){fs.writeFileSync('/tmp/shots/drop',Buffer.from(a.bytes));return read('/tmp/shots/drop')}
  if(cmd==='reply'){S.asked.push(a);return S.replies.shift()??'답변'}
  return null});
 await page.addInitScript(({theme,mode,lang,model})=>{
  localStorage.setItem('geniex-studio.settings.v1',JSON.stringify({uiMode:mode,language:lang,theme,activeModelId:model,activeModelLane:'Shared GGUF',autoUpdateCheck:false}));
  window.isTauri=true; let id=1; const cbs={}; const saved=[]; window.__calls=[];
  const now=Math.floor(Date.now()/1000); const sessions=[{id:'old1',title:'4분기 보고서 요약'},{id:'old2',title:'회의 일정 바꾸는 메일'}].map(s=>({...s,modelId:model,target:'x64',createdAt:now,updatedAt:now,messageCount:2,lastTtftMs:null}));
  window.__TAURI_INTERNALS__={transformCallback:(f)=>{cbs[id]=f;return id++},unregisterCallback(){},metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
  invoke:async(cmd,args)=>{window.__calls.push(cmd);
   if(cmd.startsWith('document_')&&cmd!=='document_open'){return window.__be(cmd,args instanceof Uint8Array?{bytes:[...args]}:args)}
   switch(cmd){
   case'get_hardware_info':return{arch:'x64',isArm64:false,osRelease:null,cpuBrand:'Intel Core i7',physicalCores:8,logicalCores:16,cpuFeatures:[],totalRamGb:31.7,usedRamGb:10.2,adapters:[],geniexDetected:false,geniexPath:null,x64RuntimeDir:'',x64RuntimeReady:true,isWos:false};
   case'runtime_status':return{x64:{ready:true,runtimeDir:'',modelsDir:'',ggufs:[]},geniex:{detected:false,path:null,serving:false},remote:{connected:false,baseUrl:null,authenticated:false},remoteHost:{active:false,port:null,pin:null,addresses:[]}};
   case'list_models':return[{id:model,displayName:model.split('/')[1].replace('-GGUF',''),category:'local',lane:'Shared GGUF',capabilities:['x64 Vulkan','Text'],estRamGb:2.9,installed:true}];
   case'store_snapshot':return{catalog:{schema:1,entries:[]},platform:{},modelsDir:'',ggufs:[{id:model,fileName:model.split('/')[1].replace('-GGUF','')+'.gguf',sizeGb:2.9,vision:false}],geniexFound:false,geniexModels:null,geniexError:null};
   case'model_capabilities':return{vision:false,audio:false,source:'x'};
   case'stt_status':return{ready:true,runtimeReady:true,modelReady:true,models:[]};
   case'db_list_sessions':return sessions;
   case'db_create_session':sessions.unshift({id:args.id,title:args.title,modelId:model,target:'x64',createdAt:now,updatedAt:now,messageCount:2,lastTtftMs:null});return;
   case'db_save_message':saved.push(args.message);return;
   case'db_load_messages':return saved.filter(m=>m.sessionId===args.sessionId);
   case'stream_chat':{const text=await window.__be('reply',args.request);const c={reasoning:'',ttftMs:900,decodeTps:12,promptTps:80,engineBadge:'llama.cpp',totalTokens:50,promptTokens:900,cachedTokens:0,engineBuild:null,truncated:false,error:null};
     const send=args.onChunk.onmessage?m=>args.onChunk.onmessage(m):()=>{};send({...c,token:text,done:false});if(window.__hold)await new Promise(r=>window.__go=r);send({...c,token:'',done:true});return}
   case'plugin:event|listen':return 1;
   case'plugin:app|version':return'0.4.2';
   case'telemetry_sample':throw'no';
   default:return null}}};
 },{theme,mode,lang,model});
 await page.goto('http://localhost:1420/'); await page.waitForTimeout(1200); return{b,page}}};
