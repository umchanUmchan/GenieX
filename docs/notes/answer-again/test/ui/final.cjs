const T=require('./lib.cjs');const{S,M}=T;const OUT='docs/notes/answer-again/built/';
(async()=>{for(const theme of['light','dark']){Object.assign(S,{replies:[],files:[],asked:[]});
 const u=await T.open({theme,scale:2,w:1280,h:640,ggufs:[M('Qwen3-4B-Q4_0',2.4),M('Qwen3-8B-Q4_0',4.8)]});const{page,btn}=u;
 S.files.push('디자인 용역 계약서.hwpx');await btn('문서').click();await page.waitForTimeout(500);
 S.replies.push('중도금은 11,550,000원입니다. [3]','중도금은 **15,400,000원**이며, 중간 시안 승인일로부터 10일 이내에 지급합니다. [3]');
 await u.ask('중도금은 얼마이고 언제 지급하나요?');await btn('답이 이상해요').click();await page.waitForTimeout(500);
 await page.screenshot({path:OUT+'1-choices-'+theme+'.png'});
 if(theme==='light'){await btn('다시 답하기',false).click();await page.waitForTimeout(700);await page.screenshot({path:OUT+'2-answered-again.png'});
  await btn('답이 이상해요').click();await btn('새 대화에서 묻기',false).click();await page.waitForTimeout(600);await page.screenshot({path:OUT+'3-new-chat.png'})}
 await u.b.close()}})()
