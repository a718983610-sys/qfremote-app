'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

test('the cancelled 17 shot placeholders are not present on any public page',()=>{
  let slots=0;
  for(const rel of ['index.html','features/index.html','download/index.html','3.0/index.html']){
    const html=fs.readFileSync(path.join(root,rel),'utf8');
    slots+=(html.match(/<figure\b[^>]*data-slot="[^"]+"/g)||[]).length;
    assert.doesNotMatch(html,/新版实拍待验收|待新版实拍|图位\s+[A-Z]-\d+/);
  }
  assert.equal(slots,0,'站长已取消原 17 个官网图位');
  assert.match(fs.readFileSync(path.join(root,'SHOTS.md'),'utf8'),/已取消原 17 个官网图位/);
  assert.equal(fs.existsSync(path.join(root,'assets/shots')),false);
});
