import {test} from 'node:test';import assert from 'node:assert/strict';import {setTimeout as delay} from 'node:timers/promises';
import {createClient} from '../sdk.js';import {setup} from '../../../server/ext/lea/test/control-fixture.cjs';
test('identical host packets do not advance conditional snapshot sequence or spend another quota unit',async t=>{
 const {baseUrl,issue,b,tile,call}=await setup(t,{plan:()=>({quotaLimit:5})});const {key}=await issue();
 const c=createClient({baseUrl,apiKey:key});await c.openControl({channel:'snapshot'});
 const frames=c.frames({snapshotIntervalMs:40});const first=(await frames.next()).value;const pending=frames.next();
 const left=(await call('/me',key)).record.quota_remaining;
 for(let n=0;n<60;n++)b.session.kvm._feedBinary(tile());
 await delay(220);
 const remaining=(await call('/me',key)).record.quota_remaining;
 await c.close();await pending;await frames.return();
 assert.equal(remaining,left,'duplicate transport observations are not new chargeable pictures');
 assert.equal(first.complete,true);
});
