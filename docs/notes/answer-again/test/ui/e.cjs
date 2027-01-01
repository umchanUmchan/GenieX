const T=require('./lib-slow.cjs');const{S}=T;const reset=()=>Object.assign(S,{replies:[],files:[],asked:[],gone:false});
const calls=(p,n)=>p.evaluate(n=>window.__calls.filter(c=>c===n).length,n);
(async()=>{
 for(const o of [{},{theme:'dark',lang:'en'},{w:620,h:760}]){reset();const u=await T.open(o);const{page}=u;const L=o.lang==='en';const n=L?'en':o.w?'narrow':'ko';
  S.files.push('디자인 용역 계약서.hwpx');S.replies.push('중도금은 11,550,000원입니다. [3]');
  await page.getByRole('button',{name:L?/^(Document|File)/:'문서',exact:!L}).first().click();await page.waitForTimeout(500);
  await u.ask('중도금은 얼마이고 언제 지급하나요?');
  await page.getByRole('button',{name:/답이 이상해요|Answer looks wrong/}).click();await page.waitForTimeout(150);
  const gap=()=>page.evaluate(()=>{const g=document.querySelector('[role=group][aria-label="답이 이상해요"],[role=group][aria-label="Answer looks wrong"]');let s=g.parentElement;while(s&&!/auto|scroll/.test(getComputedStyle(s).overflowY))s=s.parentElement;return Math.round(s.getBoundingClientRect().bottom-g.getBoundingClientRect().bottom)});
  const a=await gap();await page.waitForTimeout(1200);console.log(n,'room below: checking',a,'known',await gap());await u.shot('e-'+n);
  await page.getByRole('button',{name:/원문에서 확인하기|Check the original/}).click();await page.waitForTimeout(300);
  console.log(n,'opened',await calls(page,'document_open'),'asked',S.asked.length,'open',await page.locator('[role=group]').count());await u.b.close()}
 reset();{const u=await T.open();const{page,btn}=u;// 창에 끌어다 놓은 파일: 경로가 없다
  await page.evaluate(()=>{const orig=window.__TAURI_INTERNALS__.invoke;window.__orig=orig});
  S.files.push('계약서.hwpx');await btn('문서').click();await page.waitForTimeout(400);S.replies.push('문서에 없습니다.');await u.ask('보험은 누가 드나요?');
  await btn('답이 이상해요').click();await page.waitForTimeout(1000);await u.shot('e-missing');await u.b.close()}
})();
