const {S,open}=require('./lib.cjs');
(async()=>{let status={folders:[],problemCount:0,problems:[],bytes:4096,meaning:'noModel',secondsLeft:null,tooMany:false,maxFiles:5000,reading:false};
S.lib=(c)=>c==='library_status'?status:null;
const {b,page,shot}=await open({mode:'expert',theme:'dark',w:1600});
await page.getByRole('button',{name:'My_Docs.search'}).click();await page.waitForTimeout(500);await shot('ex-1');
status={...status,meaning:'unavailable',folders:[{id:1,path:'D:\\Work',name:'Work',paused:true,missing:false,total:41,read:30,failed:1,understood:0}]};await page.waitForTimeout(1700);await shot('ex-2');
await page.getByRole('button',{name:'Ask',exact:true}).click();await page.waitForTimeout(500);await shot('ex-3');await b.close()})()
