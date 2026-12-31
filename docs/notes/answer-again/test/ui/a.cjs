const T=require('./lib.cjs');const{S,M}=T;
(async()=>{
 const u=await T.open({ggufs:[M('Qwen3-4B-Q4_0',2.4),M('Qwen3-8B-Q4_0',4.8)]});const{page,btn}=u;
 S.replies.push('대한민국의 수도는 부산입니다. 부산은 1394년부터 수도였습니다.','대한민국의 수도는 **서울**입니다.','대한민국의 수도는 **서울특별시**이며, 약 940만 명이 삽니다.');
 await u.ask('대한민국의 수도는 어디야?');await u.shot('1-reply');
 await btn('답이 이상해요').click();await page.waitForTimeout(400);await u.shot('2-open');
 await page.keyboard.press('Escape');
 console.log('esc closes only with focus inside', await btn('다시 답하기',false).count());
 if(!await btn('다시 답하기',false).count())await btn('답이 이상해요').click();
 await btn('다시 답하기',false).click();await page.waitForTimeout(500);await u.shot('3-again');
 await btn('답이 이상해요').click();await btn('더 큰 모델에 묻기',false).click();await page.waitForTimeout(700);await u.shot('4-bigger');
 console.log(S.asked.map(a=>[a.model,a.temperature,a.history.length,a.prompt]));
 console.log('buttons', await btn('답이 이상해요').count(), 'folded', await page.locator('details summary').allTextContents());
 await btn('답이 이상해요').click();await btn('새 대화에서 묻기',false).click();await page.waitForTimeout(500);await u.shot('5-new');
 console.log('box:',await u.box.inputValue());
 await u.b.close();
})();
