import assert from 'node:assert/strict';import {fixtureHost,appearance,contract} from './host.mjs';
let id='fixture-A';const send=fixtureHost(()=>id);assert.equal(send({op:'save',theme:'dark'}).ok,true);assert.equal(send({op:'load'}).theme,'dark');id='fixture-B';assert.equal(send({op:'load'}).theme,'default');
for(const op of ['authorize','isPro','generateAI'])assert.deepEqual(send({op}),{ok:false,businessAuthority:false});
assert.equal(send({op:'load',accountId:'fixture-A'}).ok,false);assert.equal(send({op:'save',theme:'n/a'}).ok,false);id=null;assert.equal(send({op:'load'}).ok,false);
let n=0;const propose=()=>{n++;return 'fixture';};for(const s of ['DENY','UNKNOWN','UNAVAILABLE','OTHER']){const r=appearance(s,true,propose);assert.equal(r.realServiceAuthorized,false);assert.equal(r.theme,'default');}
assert.equal(appearance('ALLOW',false,propose).theme,'default');assert.equal(n,0);assert.equal(appearance('ALLOW',true,propose).theme,'fixture');assert.equal(n,1);assert.equal(contract.mobileShared,2);console.log('PASS: session isolation; strict load/save schema; fail closed; four states; non-ALLOW propose 0; synthetic ALLOW 1.');
