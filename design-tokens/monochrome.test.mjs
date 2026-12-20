import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyTheme} from '../server/webapp/theme-picker.mjs';
const get=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const tokens=JSON.parse(get('design-tokens/tokens.json'));
const gray=(hex)=>/^#([0-9a-f]{2})\1\1$/i.test(hex);
test('ordinary work chrome uses exact neutral roles; Pro limits color to warm gold accent',()=>{
 for(const key of ['brand','link','calmPage','calmSurface','calmLine','calmSoft','calmInk','calmMuted','workAccent','workAccentOn','workAccentWash','workAccentEdge'])
  for(const mode of ['light','dark'])assert.ok(gray(tokens.color[key][mode]),key+' '+mode);
 for(const [id,p] of Object.entries(JSON.parse(get('server/ext/theme-palettes.generated.json')))){
  for(const field of ['bg','surface','text'])assert.ok(gray(p[field]),id+' '+field);
  if(id.startsWith('pro-')||id==='custom')assert.match(p.accent,/^#(?:c9a45c|e3c078)$/);
  else assert.ok(gray(p.accent),id+' accent');
 }
});
function mockDoc(){
 const attr=new Map(),style=new Map();
 return {getElementById:()=>({}),documentElement:{setAttribute:(k,v)=>attr.set(k,v),removeAttribute:(k)=>attr.delete(k),style:{setProperty:(k,v)=>style.set(k,v)}},querySelectorAll:()=>[],querySelector:()=>null, attr,style};
}
test('previously stored colored palettes cannot put blue back into the Web UI',()=>{
 for(const [tier,mode,want] of [['normal','light',null],['normal','dark',null],['pro','dark','#c9a45c']]){
  const doc=mockDoc();
  const received={id:'historical',name:'fixture',tier,mode,colors:{bg:mode==='light'?'#d8eaff':'#101940',surface:mode==='light'?'#eff7ff':'#122658',accent:'#2470e0',text:mode==='light'?'#142055':'#e9f1ff'}};
  assert.ok(applyTheme(doc,received));
  for(const field of ['bg','surface','text'])assert.ok(gray(doc.style.get('--qf-theme-'+field)),field);
  const accent=doc.style.get('--qf-theme-accent');
  if(want)assert.equal(accent,want);else assert.ok(gray(accent),accent);
  assert.equal(received.colors.accent,'#2470e0','saved preferences are not overwritten by rendering');
 }
});
test('system controls are explicitly themed rather than inheriting blue platform defaults',()=>{
 const webManifest=JSON.parse(get('server/webapp/ASSETS.json'));
 const web=get('server/webapp/'+webManifest.files['app.css']);
 assert.match(web,/::selection\s*\{/);
 const windows=get('windows/shared.css');
 assert.match(windows,/accent-color\s*:\s*var\(--brand\)/);
 const android=get('android-app/lib/ui/theme.dart');
 assert.match(android,/textSelectionTheme:\s*TextSelectionThemeData\(/);
 for(const mode of ['values','values-night'])assert.match(get('android-app/android/app/src/main/res/'+mode+'/styles.xml'),/android:colorAccent/);
 const apple=get('AppleApp/Sources/QFRemoteAppleApp.swift');
 assert.match(apple,/\.tint\(obsidian \? Color\.qf\(\.obsidianAccent\) : Color\.qf\(\.brand\)\)/);
 assert.match(get('website/official/assets/site.css'),/::selection\s*\{/);
});
