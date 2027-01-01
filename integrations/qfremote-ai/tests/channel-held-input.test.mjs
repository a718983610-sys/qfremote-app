import {test} from 'node:test';import assert from 'node:assert/strict';
import {createClient} from '../sdk.js';import {setup} from '../../../server/ext/lea/test/control-fixture.cjs';

test('Pro downgrade and renewal change media without injecting key-up or mouse-up into an authorized hold',async t=>{
 const {baseUrl,issue,b,state,routes,writes}=await setup(t);const {key}=await issue();
 const client=createClient({baseUrl,apiKey:key});t.after(()=>client.close().catch(()=>{}));
 assert.equal((await client.openControl()).json.channel,'video');const session=b.session;
 assert.equal((await client.input({kind:'key-down',code:65})).status,202);
 assert.equal((await client.input({kind:'down',x:10,y:12})).status,202);
 const mark=writes.length;
 state.pro={proUntil:1};routes.controls.review();
 assert.equal((await client.keepalive()).json.channel,'snapshot');assert.equal(b.session,session);
 const releases=()=>writes.slice(mark).filter(p=>(p.readUInt16BE(0)===1&&p[4]===1&&p[5]===65)||
   (p.readUInt16BE(0)===2&&(p.readUInt16BE(4)&4)!==0));
 assert.equal(releases().length,0,'a media downgrade must not release still-authorized held input');
 assert.equal((await client.input({kind:'move',x:15,y:17})).status,202);
 assert.equal((await client.input({kind:'key-up',code:65})).status,202);
 assert.equal((await client.input({kind:'up',x:15,y:17})).status,202);
 assert.equal(releases().length,2,'physical releases arrive exactly once through snapshots');
 state.pro={permanent:true};assert.equal((await client.keepalive()).json.channel,'video');assert.equal(b.session,session);
 assert.equal(releases().length,2,'renewal cannot replay or release old input');
 await client.close();
});
