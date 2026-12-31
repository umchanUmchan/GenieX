const T=require('./run.cjs');const{S,FX}=T;
const btn=(p,n)=>p.getByRole('button',{name:n,exact:true});
(async()=>{
 for(const theme of['light','dark']){
 const{b,page}=await T.open({theme});const box=page.locator('textarea').last();
 S.files.push(['디자인 용역 계약서.hwpx',FX+'contract.hwpx']);await btn(page,'문서').click();await page.waitForTimeout(700);
 S.replies.push('중도금은 **15,400,000원**이고, 중간 시안을 승인한 뒤 **10일 이내**에 지급합니다. [4]\n\n납품이 늦으면 하루마다 계약 금액의 1,000분의 1.5를 지체상금으로 내며, 모두 합쳐 계약 금액의 10%를 넘지 않습니다. [7]');
 await box.fill('중도금은 얼마이고 언제 지급하나요? 납품이 늦으면 어떻게 되나요?');await box.press('Enter');await page.waitForTimeout(700);
 await page.screenshot({path:`/tmp/shots/answer-${theme}.png`});
 if(theme==='dark'){await b.close();continue}
 // small window: the panel lies over the chat
 await page.setViewportSize({width:900,height:640});await page.waitForTimeout(300);await page.screenshot({path:'/tmp/shots/narrow.png'});
 await page.setViewportSize({width:1280,height:800});
 // password
 S.files.push(['급여 명세.pdf',FX+'contract_password.pdf']);await btn(page,'문서').click();await page.waitForTimeout(700);
 await page.getByPlaceholder('비밀번호').fill('wrong');await btn(page,'열기').click();await page.waitForTimeout(700);
 console.log('after wrong:',await page.getByRole('alert').innerText());
 await page.screenshot({path:'/tmp/shots/password.png'});
 // hidden doc, dropped
 const data=require('fs').readFileSync(FX+'hidden.docx').toString('base64');
 await page.evaluate((d)=>{const bytes=Uint8Array.from(atob(d),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'제안서.docx'));dt.items.add(new File(['x'],'b.txt'));
  const el=document.querySelector('textarea');el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))},data);
 await page.waitForTimeout(800);
 S.replies.push('제안 금액은 99,000,000원입니다.');await box.fill('금액은 얼마인가요?');await box.press('Enter');await page.waitForTimeout(700);
 await page.screenshot({path:'/tmp/shots/hidden.png'});
 console.log(await page.locator('textarea').last().locator('xpath=..').innerText());
 // reopen
 await page.getByText('회의 일정 바꾸는 메일').click();await page.waitForTimeout(400);
 await page.getByText('중도금은 얼마이고 언제').first().click();await page.waitForTimeout(500);await page.screenshot({path:'/tmp/shots/reopened.png'});
 await b.close()}
 const{b,page}=await T.open({mode:'expert',lang:'en',model:'Qwen/Qwen3-1.7B-GGUF',theme:'dark'});
 S.files.push(['report.pdf',FX+'report.pdf']);await btn(page,'Document').click();await page.waitForTimeout(900);await page.screenshot({path:'/tmp/shots/expert.png'});
 S.replies.push('- 매출은 늘었습니다. [1]\n- 다음 분기 계획 [2, 3]');await page.getByText('Summarize').click();await page.waitForTimeout(700);await page.screenshot({path:'/tmp/shots/expert2.png'});
 await b.close();
})();
