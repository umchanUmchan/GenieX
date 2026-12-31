// 스냅드래곤 확인 뒤 고친 것: 문서 질문의 더 큰 모델, 멈춘 이유, 남는 안내문, 토큰 끝자리
const T=require('./lib.cjs');const{S,M}=T;
const reset=()=>Object.assign(S,{replies:[],files:[],asked:[],gone:false});
const notes=(p)=>p.locator('textarea').locator('..').locator('[role=status]').allTextContents();
const J={
 async unlike(){
  const E4B=M('Gemma-4-E4B-it-Q4_0',9.7);
  for(const[n,ggufs,lang]of[['4b',[M('Qwen3-4B-Q4_0',2.4),E4B],'ko'],['8b',[M('Qwen3-8B-Q4_0',4.8),E4B],'ko'],['8b-en',[M('Qwen3-8B-Q4_0',4.8),E4B],'en']]){reset();S.files.push('계약서.hwpx');
   const u=await T.open({ggufs,lang});const{page}=u;const wrong=page.getByRole('button',{name:/답이 이상해요|Answer looks wrong/});const card=page.getByRole('group',{name:/답이 이상해요|Answer looks wrong/}).getByRole('button').nth(1);
   await u.ask('안녕?');await wrong.click();await page.waitForTimeout(300);console.log(n,'chat:',await card.innerText(),await card.isDisabled());await page.keyboard.press('Escape');
   await page.getByRole('button',{name:lang==='ko'?'문서':'Document',exact:true}).click();await page.waitForTimeout(500);await u.ask('중도금은?');
   await wrong.click();await page.waitForTimeout(400);console.log(n,'document:',await card.innerText(),await card.isDisabled());await u.shot('unlike-'+n);await u.b.close()}},
 async stopped(){
  const u=await T.open({ggufs:[M('Qwen3-4B-Q4_0',2.4),M('Qwen3-8B-Q4_0',4.8)]});const{page,btn}=u;await u.ask('안녕?');
  S.replies.push({text:''});await btn('답이 이상해요').click();await page.evaluate(()=>window.__hold=true);await btn('더 큰 모델에 묻기',false).click();await page.waitForTimeout(300);
  await page.getByRole('button',{name:/멈추기/}).click();await page.evaluate(()=>{window.__hold=false;window.__go()});await page.waitForTimeout(500);
  console.log('stopped:',await notes(page),'| header',(await page.locator('header').innerText()).replace(/\n/g,' '));await u.shot('stopped');await u.b.close()},
 async notice(){
  const src=JSON.stringify({name:'계약서.pdf',path:'C:\\문서\\계약서.pdf',basis:'cited',passages:[{head:'제3조',text:'계약 금액은 38,500,000원',page:1,n:1}]});
  const saved=[{id:'1',sessionId:'old1',role:'user',content:'금액은?',attachmentLabel:'DOC 계약서.pdf'},{id:'2',sessionId:'old1',role:'assistant',content:'모릅니다.',sources:src}];
  S.gone=true;const u=await T.open({saved:structuredClone(saved)});const{page,btn}=u;
  await page.getByText('금액은?').first().click();await page.waitForTimeout(400);await btn('답이 이상해요').click();await btn('다시 답하기',false).click();await page.waitForTimeout(700);
  console.log('moved to the box:',await notes(page));await btn('새 대화').click();await page.waitForTimeout(300);console.log('in another chat:',await notes(page));
  await page.getByText('금액은?').first().click();await page.waitForTimeout(400);console.log('back:',await notes(page));
  await btn('답이 이상해요').click();await btn('다시 답하기',false).click();await page.waitForTimeout(700);console.log('again:',await notes(page));
  S.gone=false;S.files.push('계약서.pdf');await page.getByRole('button',{name:'문서',exact:true}).click();await page.waitForTimeout(600);console.log('attached:',await notes(page));
  // 새 대화에서 묻기: 새 대화로 옮겨 가도 안내문이 남아야 한다
  await page.locator('textarea').last().fill('');S.gone=true;await btn('새 대화').click();await page.waitForTimeout(200);await page.getByText('금액은?').first().click();await page.waitForTimeout(400);
  await btn('답이 이상해요').click();await btn('새 대화에서 묻기',false).click();await page.waitForTimeout(700);console.log('new chat:',await notes(page),'| box',await u.box.inputValue());await u.b.close()},
 async token(){
  const u=await T.open({mode:'expert'});const{page}=u;
  await page.evaluate(()=>{const f=window.__TAURI_INTERNALS__.invoke;window.__TAURI_INTERNALS__.invoke=(c,a)=>c==='aihub_cloud_status'?Promise.resolve({venvReady:true,clientReady:true,tokenSaved:true,tokenHint:'…a1b2'}):f(c,a)});
  await page.getByRole('button',{name:/AI Hub Cloud/}).first().click();await page.waitForTimeout(500);
  const at=page.getByText(/^saved/);console.log('token:',await at.innerText());await page.getByRole('checkbox',{name:/이름 가리기|Hide names/}).check();console.log('hidden:',await at.innerText());await u.shot('token');await u.b.close()},
};
(async()=>{for(const k of process.argv.slice(2)){reset();console.log('##',k);await J[k]()}})();
