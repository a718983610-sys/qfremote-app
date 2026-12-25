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
