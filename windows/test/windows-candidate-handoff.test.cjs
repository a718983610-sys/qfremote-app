'use strict';
const {test}=require('node:test'), a=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const source=path.join(__dirname,'..');
function fixture(t) {
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-win-handoff-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const root=path.join(home,'windows');
 for(const file of ['tools/build-qfcore-win-unpacked.sh','tools/stage-qfcore-only.cjs',
   'tools/check-qfcore-win-payload.cjs','package.json','package-lock.json','build/icon.ico','build/icon.png',
   'product-window.cjs','product-native-client.cjs','product-readonly.cjs','product-touch5.cjs',
   'product-desktop.html','product-desktop.js','product-desktop.css','product-preload.js','shared.css']) {
   const target=path.join(root,file);
   fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(source,file),target);
 }
 const git=(...args)=>execFileSync('git',['-C',home,...args],{stdio:'pipe'});
 git('init','-q');git('add','windows');
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
 const deps=path.join(root,'node_modules');
 const write=(relative,body,mode)=>{
   const dst=path.join(deps,relative);fs.mkdirSync(path.dirname(dst),{recursive:true});
   fs.writeFileSync(dst,body,{mode});
 };
 // No Electron build, network, binary execution, or genuine ASAR parsing.
 write('.bin/electron-builder',`#!/usr/bin/env node
 const fs=require('node:fs'),path=require('node:path');
 const args=process.argv.slice(2), pick=flag=>args[args.indexOf(flag)+1];
 const {directories}=JSON.parse(fs.readFileSync(pick('--config')));
 const resources=path.join(directories.output,'win-unpacked','resources');
 fs.mkdirSync(resources,{recursive:true});
 fs.writeFileSync(path.join(resources,'app.asar'),pick('--projectDir'));
 if(process.env.QFR_FIXTURE==='builder-fails') process.exit(23);
 if(process.env.QFR_FIXTURE==='verify-fails') fs.mkdirSync(path.join(resources,'app.asar.unpacked'));
 if(process.env.QFR_FIXTURE==='output-race'){
   fs.mkdirSync(process.env.QFR_FINAL);
   fs.writeFileSync(path.join(process.env.QFR_FINAL,'other-build.txt'),'keep this build');
 }
 `,0o755);
 write('@electron/asar/index.js',`
 const fs=require('node:fs'),path=require('node:path');
 const stage=a=>fs.readFileSync(a,'utf8');
 exports.listPackage=a=>[...fs.readdirSync(stage(a)),'build/icon.png'].map(n=>'/'+n);
 exports.statFile=(_a,n)=>n==='build'?{files:{}}:{size:1};
 exports.extractFile=(a,n)=>fs.readFileSync(path.join(stage(a),n));
 `,0o644);
 const target=path.join(root,'candidate');
 const build=mode=>spawnSync('bash',[path.join(root,'tools/build-qfcore-win-unpacked.sh'),target],
   {encoding:'utf8',env:{...process.env,QFR_FIXTURE:mode,QFR_FINAL:target}});
 return {root,target,build};
}
for(const mode of ['builder-fails','verify-fails']) test(`Windows candidate is not handed off when ${mode}`,t=>{
 const f=fixture(t), run=f.build(mode);
 a.notEqual(run.status,0,run.stdout);
 a.equal(fs.existsSync(f.target),false,'failed output must not appear at the candidate path');
 a.equal(fs.readdirSync(f.root).some(name=>name.startsWith('.qfr-win-stage.')),false,'scratch must be removed');
});
test('verified Windows payload is handed off at the usual path only once',t=>{
 const f=fixture(t), run=f.build('valid');
 a.equal(run.status,0,run.stderr);
 a.match(run.stdout,/"files":12/);
 a.ok(fs.statSync(path.join(f.target,'win-unpacked','resources','app.asar')).isFile());
 a.notEqual(f.build('valid').status,0);
});
test('a concurrently created candidate directory is not touched',t=>{
 const f=fixture(t), run=f.build('output-race');
 a.notEqual(run.status,0);
 a.deepEqual(fs.readdirSync(f.target),['other-build.txt']);
});
