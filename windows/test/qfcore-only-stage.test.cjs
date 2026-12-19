'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const windows=path.join(__dirname,'..'), script=path.join(windows,'tools','stage-qfcore-only.cjs');
test('staged Windows QFCore app contains only its actual runtime files',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-qfcore-stage-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const out=path.join(temp,'out');
 const r=spawnSync(process.execPath,[script,out],{encoding:'utf8'});
 a.equal(r.status,0,'product-only stage not available: '+r.stderr);
 const manifest=JSON.parse(fs.readFileSync(path.join(out,'package.json')));
 const routes=[
  'main.js','product-window.cjs','product-native-client.cjs','product-readonly.cjs','product-touch5.cjs',
  'product-desktop.html','product-desktop.js','product-desktop.css','product-preload.js','shared.css','build/icon.png','package.json'];
 const walk=(at,prefix='')=>fs.readdirSync(at,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(at,e.name),prefix+e.name+'/'):[prefix+e.name]);
 a.deepEqual(walk(out).sort(),routes.sort());
 a.equal(manifest.main,'main.js');a.equal(manifest.version,'3.0.0');
 for (const file of routes.filter(p=>p!=='main.js'&&p!=='package.json')){
  a.deepEqual(fs.readFileSync(path.join(out,file)),fs.readFileSync(path.join(windows,file)),file);
 }
 const calls=[];
 new Function('require',fs.readFileSync(path.join(out,'main.js'),'utf8'))(name=>{
   calls.push(name);if(name==='electron') return {};
   if(name==='./product-window.cjs') return {start:(_e,provider)=>{a.equal(provider,null);calls.push('closed');}};
   throw new Error('unexpected import '+name);
 });
 a.deepEqual(calls,['./product-window.cjs','electron','closed']);
 const again=spawnSync(process.execPath,[script,out],{encoding:'utf8'});
 a.notEqual(again.status,0,'existing target must not be overwritten');
 a.deepEqual(walk(out).sort(),routes.sort());
});
