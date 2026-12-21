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

test('candidate staging refuses a changed renderer before emitting any files',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-win-inputs-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const root=path.join(temp,'windows');
 for(const file of ['tools/stage-qfcore-only.cjs','package.json','product-window.cjs','product-native-client.cjs',
 'product-readonly.cjs','product-touch5.cjs','product-desktop.html','product-desktop.js','product-desktop.css',
 'product-preload.js','shared.css','build/icon.png']){
  const target=path.join(root,file);
  fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(windows,file),target);
 }
 const git=(...args)=>{
  const result=spawnSync('git',['-C',temp,...args],{encoding:'utf8'});
  a.equal(result.status,0,result.stderr);
 };
 git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','clean');
 const stage=path.join(root,'tools','stage-qfcore-only.cjs');
 a.equal(spawnSync(process.execPath,[stage,path.join(temp,'clean')]).status,0);
 fs.appendFileSync(path.join(root,'product-desktop.js'),'\n// local draft; not in revision\n');
 const target=path.join(temp,'unexpected');
 const refusal=spawnSync(process.execPath,[stage,target],{encoding:'utf8'});
 a.notEqual(refusal.status,0);
 a.match(refusal.stderr,/differs from committed Windows input/);
 a.equal(fs.existsSync(target),false);
 fs.appendFileSync(path.join(root,'product-desktop.html'),'\n<iframe src="/console-engine"></iframe>\n');
 git('add','windows/product-desktop.js','windows/product-desktop.html');
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','old renderer fixture');
 const oldOutput=path.join(temp,'legacy');
 const legacy=spawnSync(process.execPath,[stage,oldOutput],{encoding:'utf8'});
 a.notEqual(legacy.status,0,'a committed old route in a known file must still be refused');
 a.match(legacy.stderr,/retired transport.*product-desktop\.html/i);
 a.equal(fs.existsSync(oldOutput),false);
});


test('known Windows runtime literals reject retired device APIs but keep the product directory',()=>{
 const {verifyRuntimeTransport}=require(script);
 for (const literal of ['/api/device/resolve?fixture','/api/device/presence?fixture','/lock/devices']){
  a.throws(()=>verifyRuntimeTransport('product-desktop.js',Buffer.from(JSON.stringify(literal))),
     /retired transport/);
 }
 for (const literal of ['/license/api/qfcore/directory','/api/device/resolve-help']){
  a.doesNotThrow(()=>verifyRuntimeTransport('product-desktop.js',Buffer.from(JSON.stringify(literal))));
 }
});
