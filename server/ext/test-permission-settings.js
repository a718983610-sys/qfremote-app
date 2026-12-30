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
// expired 不在这里拒绝（站长铁律：不要判定门槛，过期买新钥重绑；
// 权限在 API 设置自设、默认全开）。过期只在 desk 回换钥提示，
// 不拒登录用户的键鼠/快照；开关与撤权仍照常拒绝（见下两行+master/item 行）。
assert.strictEqual(allows(null,'input',{...ctx,expired:true}).ok, true, 'expired 不拒键鼠');
assert.strictEqual(allows(null,'screen',{...ctx,expired:true}).ok, true, 'expired 不拒快照');
assert.strictEqual(allows({master:false},'input',{...ctx,expired:true}).ok, false, 'expired+总开关关仍拒');
assert.strictEqual(allows({items:{input:false}},'input',{...ctx,expired:true}).ok, false, 'expired+分项关仍拒');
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
