// Bare number reply, unread pages, a narrow window, a double click on the picker.
const T=require('./run.cjs');const{S,FX}=T;
(async()=>{const{b,page}=await T.open({w:480,h:760,scale:1,mode:process.argv[2]||'beginner'});
 const box=page.locator('textarea').last();
 S.files.push(['디자인 용역 계약서.hwpx',FX+'contract.hwpx'],['둘째.hwpx',FX+'contract.hwpx']);
 await page.getByRole('button',{name:'문서',exact:true}).dblclick();await page.waitForTimeout(900);
 console.log('dialogs left (1 = only one opened):',S.files.length);
 S.replies.push('[7]');await box.fill('납품이 늦으면 어떻게 돼?');
 const send=page.getByRole('button',{name:/보내기|^Send$/});console.log('send button',await send.boundingBox());
 await page.screenshot({path:'/tmp/shots/e1.png'});
 await box.press('Enter');await page.waitForTimeout(900);await page.screenshot({path:'/tmp/shots/e2.png'});
 const close=page.getByRole('button',{name:'원문 닫기'});if(await close.count())await close.click();await page.waitForTimeout(200);await page.screenshot({path:'/tmp/shots/e3.png'});
 await b.close()})();
