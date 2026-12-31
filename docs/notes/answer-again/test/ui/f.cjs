const T=require('./lib-slow.cjs');const{S}=T;
(async()=>{for(const w of [1500,1600,1700,1920]){Object.assign(S,{replies:[],files:[],asked:[],gone:false});const u=await T.open({w,h:700});const{page,btn}=u;
 for(let i=0;i<5;i++)await u.ask('질문 '+i+' 입니다');await btn('답이 이상해요').click();await page.waitForTimeout(250);
 const gap=()=>page.evaluate(()=>{const g=document.querySelector('[role=group][aria-label="답이 이상해요"]');let s=g.parentElement;while(s&&!/auto|scroll/.test(getComputedStyle(s).overflowY))s=s.parentElement;return [Math.round(s.getBoundingClientRect().bottom-g.getBoundingClientRect().bottom),Math.round(g.getBoundingClientRect().height)]});
 const a=await gap();await page.waitForTimeout(1200);console.log(w,'checking',a,'known',await gap());await u.b.close()}})();
