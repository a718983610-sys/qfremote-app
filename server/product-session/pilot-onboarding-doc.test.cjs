'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');

const doc=readFileSync(join(__dirname,'PILOT-ONBOARDING.zh-Hans.md'),'utf8');
const source=readFileSync(join(__dirname,'pilot-onboarding.cjs'),'utf8');

test('the private host handoff documents the current receipt and exact reviewed scope',()=>{
  const domain=source.match(/checkFrame\(ownerFrame,'([^']+)'/)[1];
  const schema=source.match(/o\.schema==='([^']+)'/)[1];
  const fields=source.match(/const ownerScopeFields=\[([^\]]+)\]/)[1].match(/'[^']+'/g).map(s=>s.slice(1,-1));
  const handoff=doc.split('### 宿主确认交接')[1]?.split('\n## ')[0];
  assert.ok(handoff,'missing private host handoff');
  for(const text of [schema,domain,'reviewDevice','bindDevice',...fields,
    'host_native_interactive','allow_view_only','15 秒','不自动重试']){
    assert.ok(handoff.includes(text),'missing handoff field or guard: '+text);
  }
  assert.ok(!doc.includes('qfr.pilot-owner-confirm.v1'),'obsolete owner receipt must not be offered');
});
