'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {verify}=require('../tools/check-qfcore-win-payload.cjs');
const w=path.join(__dirname,'..');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-payload-check-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const stage=path.join(dir,'stage'), payload=path.join(dir,'payload');
 execFileSync(process.execPath,[path.join(w,'tools/stage-qfcore-only.cjs'),stage]);
 const resource=path.join(payload,'resources');fs.mkdirSync(resource,{recursive:true});
 fs.writeFileSync(path.join(resource,'app.asar'),'synthetic-reader-record');
 const names=[...fs.readdirSync(stage).filter(n=>n!=='build'),'build','build/icon.png'];
 const inspector={
  listPackage:()=>names.map(n=>'/'+n),
  statFile:(_,n)=>n==='build'?{files:{'icon.png':{size:262437}}}:{size:fs.statSync(path.join(stage,n)).size},
  extractFile:(_,n)=>fs.readFileSync(path.join(stage,n)),
 };
 return {stage,payload,resource,names,inspector};
}
test('exact staged bytes pass, with package version and entry checked',t=>{
 const f=fixture(t);assert.equal(verify(f.stage,f.payload,f.inspector).files,12);
});
test('stale legacy file or any unpacked application tree prevents packaging',t=>{
 const f=fixture(t);f.names.push('qf-agent-heal.ps1');assert.throws(()=>verify(f.stage,f.payload,f.inspector));
 f.names.pop();fs.mkdirSync(path.join(f.resource,'app.asar.unpacked'));assert.throws(()=>verify(f.stage,f.payload,f.inspector));
});
test('changed main or metadata version, even with the same file names, fails',t=>{
 const f=fixture(t), base=f.inspector.extractFile;
 f.inspector.extractFile=(a,n)=>n==='main.js'?Buffer.from('different product bytes'):base(a,n);
 assert.throws(()=>verify(f.stage,f.payload,f.inspector),/main.js/);
 f.inspector.extractFile=(a,n)=>n==='package.json'?Buffer.from(JSON.stringify({...JSON.parse(base(a,n)),version:'2.4.4'})):base(a,n);
 assert.throws(()=>verify(f.stage,f.payload,f.inspector),/package.json/);
});

test('known runtime filename and matching bytes still cannot ship a retired dependency',t=>{
 const f=fixture(t);
 fs.appendFileSync(path.join(f.stage,'product-window.cjs'), "\nrequire('meshcentral');\n");
 assert.throws(()=>verify(f.stage,f.payload,f.inspector),/retired transport.*product-window\.cjs/i);
});
