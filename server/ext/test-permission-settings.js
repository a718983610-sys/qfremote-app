'use strict';
const assert = require('assert');
const { defaults, normalize, allows } = require('./permission-settings');
const ctx = { owner:true, credentialValid:true };
assert.strictEqual(defaults().master, true);
assert.strictEqual(defaults().items.system, true, '系统层级默认开');
for (const k of ['screen','input','clipboard','files','audio','system'])
  assert.strictEqual(allows(null, k, ctx).ok, true, k+' 默认放行不审批');
assert.strictEqual(allows(null,'input',ctx).approval, 'none');
assert.strictEqual(allows({master:false},'input',ctx).ok, false);
assert.strictEqual(allows({items:{system:false}},'system',ctx).ok, false);
assert.strictEqual(allows(null,'input',{owner:false,credentialValid:true}).ok, false);
assert.strictEqual(allows(null,'input',{owner:true,credentialValid:false}).ok, false);
assert.strictEqual(allows(null,'input',{...ctx,expired:true}).ok, false);
assert.strictEqual(allows(null,'input',{...ctx,revoked:true}).ok, false);
assert.deepStrictEqual(normalize(null), defaults());
console.log('permission-settings: all pass');
// 持久化/刷新保留/关闭立即停/旧会话generation
const fs=require('fs'),os=require('os'),path=require('path');
const {createStore}=require('./permission-settings');
const f=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'perm-')),'p.json');
fs.writeFileSync(f,'{}',{flag:'wx',mode:0o600}); // isolated initialized fixture only
let st=createStore(f);
assert.strictEqual(st.check('u1','ui.click').ok,true);
let r=st.set('u1',{items:{input:false}}); assert.strictEqual(r.turnedOff,true); assert.strictEqual(r.generation,1);
st=createStore(f); // 刷新/重启后保留
assert.strictEqual(st.get('u1').settings.items.input,false);
assert.strictEqual(st.check('u1','ui.click').ok,false,'关闭立即停');
assert.strictEqual(st.check('u1','ui.snapshot').ok,true);
r=st.set('u1',{master:false}); assert.strictEqual(st.check('u1','ui.snapshot').ok,false);
console.log('permission-store: all pass');
