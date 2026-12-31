const fs=require('fs');let s=fs.readFileSync('docs/notes/answer-again/test/ui/lib.cjs','utf8');
s=s.replace("if(cmd.startsWith('document_')&&cmd!=='document_open')return","if((cmd.startsWith('document_')&&cmd!=='document_open')||cmd.startsWith('library_')||cmd.startsWith('license_'))return");
s=s.replace("await page.exposeFunction('__be',async(cmd,a)=>{","await page.exposeFunction('__be',async(cmd,a)=>{ if(S.lib&&cmd.startsWith('library_')){const r=S.lib(cmd,a);if(r instanceof Error)throw r;return r}");
s=s.replace("'/tmp/ag/shots/'","'<work>/w/ui/shots/'");
const m=new module.constructor();m.paths=module.paths;m._compile(s,'<work>/w/ui/lib2.cjs');module.exports=m.exports;
