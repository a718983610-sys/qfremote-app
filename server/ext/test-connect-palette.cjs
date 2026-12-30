'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');let browser;
test.before(async()=>{browser=await chromium.launch({executablePath:process.env.QF_BROWSER_EXECUTABLE||'/usr/bin/chromium',args:['--no-sandbox']});});
test.after(async()=>{if(browser)await browser.close();});
for(const width of [390,1440])test('session controls, status and diagnostics use a neutral palette at '+width+'px',async t=>{
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{run}=loadApp(t);
 const markup=run("sessionMarkup('Computer','desktop')");
 const page=await browser.newPage({viewport:{width,height:900}});t.after(()=>page.close());const base=path.join(__dirname,'../webapp');
 await page.setContent('<style>'+fs.readFileSync(path.join(base,'app.css'),'utf8')+'\n'+fs.readFileSync(path.join(base,'session.css'),'utf8')+'</style>'+markup+'<div class="qf-session-backdrop"></div>');
 const colors=await page.evaluate(()=>['.sv-btn--primary','.sv-input','.sv-badge','.sv-sheet__lbl','.qf-session-backdrop'].flatMap(selector=>{
  const el=document.querySelector(selector),s=getComputedStyle(el);return[s.color,s.backgroundColor];
 }));
 for(const c of colors){const n=c.match(/[\d.]+/g)?.map(Number)||[];assert.ok(n.length>=3,c);assert.ok(Math.abs(n[0]-n[1])<=1&&Math.abs(n[1]-n[2])<=1,'non-neutral session color: '+c);}
});
test('valid Pro uses black and gold while expired Pro returns to neutral controls',async t=>{
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{run}=loadApp(t);
 const page=await browser.newPage();t.after(()=>page.close());
 const base=path.join(__dirname,'../webapp'),css=fs.readFileSync(path.join(base,'app.css'),'utf8')+fs.readFileSync(path.join(base,'session.css'),'utf8');
 for(const valid of [true,false]){
  const markup=run('S.license={entitlement:{proActive:true,proUntil:Date.now()'+(valid?'+60000':'-1')+'}};sessionMarkup("Computer","desktop")');
  await page.setContent('<style>'+css+'</style>'+markup);
  const r=await page.evaluate(()=>({pro:document.getElementById('qfViewer').dataset.pro,color:getComputedStyle(document.querySelector('.sv-btn--primary')).backgroundColor}));
  assert.equal(r.pro,String(valid));const [red,green,blue]=r.color.match(/[\d.]+/g).map(Number);
  if(valid)assert.ok(red>green&&green>blue,'Pro should be gold');else assert.equal(red,blue);
 }
});
test('actual native palette getters return neutral RGB values in both saved theme modes',t=>{
 // Execute the real pure palette getters with a minimal Color value adapter;
 // this does not claim a Flutter widget build or physical screen rendering.
 const os=require('node:os'),{spawnSync}=require('node:child_process');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-native-palette-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/ui/theme.dart'),'utf8');
 const a=source.indexOf('class QfPalette {'),b=source.indexOf('\n/// 三端统一标度',a);
 const code=[
  'enum QfThemeMode{blue,dark}class BoxShadow{}class Color{final int value;const Color(this.value);Color withValues({double? alpha})=>this;}class Colors{static const white=Color(0xFFFFFFFF),black=Color(0xFF000000);}',
  source.slice(a,b),
  'void main(){for(final mode in QfThemeMode.values){final p=QfPalette(mode);for(final c in [QfPalette.brand,QfPalette.navy,p.toolbarColor,p.pageColor,p.statusLineColor,p.cardColor,p.onCard,p.onCardDim,p.tileFill,p.iconChipColor]){final r=(c.value>>16)&255,g=(c.value>>8)&255,b=c.value&255;assert(r==g&&g==b);}}}',
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
