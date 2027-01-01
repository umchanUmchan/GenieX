const T=require('./lib.cjs');const{S,M}=T;
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';
const reset=()=>Object.assign(S,{replies:[],files:[],asked:[],gone:false});
const J={
 async doc(){ // 문서 질문: 다시, 새 대화, 더 큰 모델 없음(받기 안내)
  const u=await T.open();const{page,btn}=u;S.files.push('디자인 용역 계약서.hwpx');
  await btn('문서').click();await page.waitForTimeout(500);
  S.replies.push('중도금은 11,550,000원입니다. [3]','중도금은 **15,400,000원**이며, 중간 시안 승인일로부터 10일 이내에 지급합니다. [3]');
  await u.ask('중도금은 얼마이고 언제 지급하나요?');await btn('답이 이상해요').click();await page.waitForTimeout(400);await u.shot('doc-1-open');
  await btn('다시 답하기',false).click();await page.waitForTimeout(700);await u.shot('doc-2-again');
  const[a,b]=S.asked;console.log('doc again: same request',JSON.stringify({...a,temperature:0})===JSON.stringify({...b,temperature:0}),a.temperature,b.temperature);
  await btn('답이 이상해요').click();await btn('새 대화에서 묻기',false).click();await page.waitForTimeout(500);await u.shot('doc-3-new');
  console.log('doc kept in the new chat',await page.getByText('읽기 완료').count(),'| box',await u.box.inputValue());
  await u.box.press('Enter');await page.waitForTimeout(500);console.log('sent with the document',S.asked.length,JSON.stringify(S.asked[2].history).includes('38,500,000'),S.asked[2].temperature);
  await btn('답이 이상해요').click();await btn('더 큰 모델 보러 가기',false).click();await page.waitForTimeout(500);await u.shot('doc-4-models');
  console.log('downloads',await page.evaluate(()=>window.__calls.filter(c=>/download|pull/.test(c))));await u.b.close()},
 async reopen(){ // 다시 연 대화: 문서 경로가 있을 때, 파일이 없을 때, 사진일 때
  const src=JSON.stringify({name:'계약서.pdf',path:'C:\\문서\\계약서.pdf',basis:'cited',passages:[{head:'제3조',text:'계약 금액은 38,500,000원',page:1,n:1}]});
  const saved=[{id:'1',sessionId:'old1',role:'user',content:'금액은?',attachmentLabel:'DOC 계약서.pdf'},{id:'2',sessionId:'old1',role:'assistant',content:'모릅니다.',sources:src}];
  for(const gone of [false,true]){reset();S.gone=gone;const u=await T.open({saved:structuredClone(saved)});const{page,btn}=u;
   await page.getByText('금액은?').first().click();await page.waitForTimeout(500);await btn('답이 이상해요').click();await btn('다시 답하기',false).click();await page.waitForTimeout(800);
   console.log('reopened document, file gone',gone,'asked',S.asked.length,'box',JSON.stringify(await u.box.inputValue()),'folded',await page.locator('details').count());await u.shot('reopen-'+gone);await u.b.close()}
  reset();const u=await T.open({ggufs:[M('Qwen3-VL-2B-Instruct-Q4_0',1.5,true)],saved:[{id:'1',sessionId:'old1',role:'user',content:'이 사진은 뭐야?',attachmentLabel:'IMAGE x1'},{id:'2',sessionId:'old1',role:'assistant',content:'고양이입니다.'}]});
  await u.page.getByText('이 사진은 뭐야?').first().click();await u.page.waitForTimeout(500);await u.btn('답이 이상해요').click();await u.page.waitForTimeout(300);await u.shot('reopen-photo-open');await u.btn('다시 답하기',false).click();await u.page.waitForTimeout(500);
  console.log('reopened photo asked',S.asked.length,'box',await u.box.inputValue());await u.shot('reopen-photo');await u.b.close()},
 async photo(){ // 사진 뒤에 이어진 질문을 새 대화로, 그리고 더 큰 사진 모델
  const u=await T.open({ggufs:[M('Qwen3-VL-2B-Instruct-Q4_0',1.5,true),M('Qwen3-8B-Q4_0',4.8),M('Qwen3-VL-4B-Instruct-Q4_0',2.9,true)]});const{page,btn}=u;
  await page.locator('input[type=file][accept="image/*"]').setInputFiles('/tmp/ag/ui/p.png');await page.waitForTimeout(400);
  await u.ask('이 사진은 뭐야?');await u.ask('왼쪽은?');
  await btn('답이 이상해요').click();await page.waitForTimeout(300);await u.shot('photo-1-open');
  await btn('더 큰 모델에 묻기',false).click();await page.waitForTimeout(600);
  const b=S.asked[2];console.log('photo bigger',b.model,b.images.length,b.history.map(m=>[m.role,(m.images??[]).length]).join(' '));
  await btn('답이 이상해요').click();await btn('새 대화에서 묻기',false).click();await page.waitForTimeout(500);await u.shot('photo-2-new');
  await u.box.press('Enter');await page.waitForTimeout(400);console.log('photo new',S.asked[3].images.length,S.asked[3].prompt);await u.b.close()},
 async fail(){ // 더 큰 모델이 실패하면 되돌림, 기다리는 동안의 화면, 처음에 멈춤
  const u=await T.open({ggufs:[M('Qwen3-4B-Q4_0',2.4),M('Qwen3-8B-Q4_0',4.8)]});const{page,btn}=u;await u.ask('안녕?');
  S.replies.push({error:'OUT_OF_MEMORY: x'});await btn('답이 이상해요').click();await page.evaluate(()=>window.__hold=true);await btn('더 큰 모델에 묻기',false).click();await page.waitForTimeout(400);await u.shot('fail-1-wait');
  console.log('button while waiting',await btn('답이 이상해요').count());await page.evaluate(()=>{window.__hold=false;window.__go()});await page.waitForTimeout(500);await u.shot('fail-2');
  console.log('model after failure',await page.locator('header button').nth(0).textContent(),'buttons',await btn('답이 이상해요').count());
  S.replies.push('다시 쓴 답');await btn('답이 이상해요').click();await btn('다시 답하기',false).click();await page.waitForTimeout(500);await u.shot('fail-3');console.log(S.asked.map(a=>a.model));await u.b.close()},
 async looks(){
  for(const[n,o]of[['dark',{theme:'dark'}],['narrow',{w:620,h:760}],['en',{lang:'en'}],['expert',{mode:'expert',theme:'dark'}],['small-ram',{ram:7.7}]]){reset();const u=await T.open(o);
   for(let i=0;i<4;i++)await u.ask('질문 '+i+' 입니다');await u.page.getByRole('button',{name:/답이 이상해요|Answer looks wrong/}).click();await u.page.waitForTimeout(500);await u.shot('look-'+n);await u.b.close()}},
};
(async()=>{await Promise.all([])
 for(const k of process.argv.slice(2)){reset();console.log('##',k);await J[k]()}})();
