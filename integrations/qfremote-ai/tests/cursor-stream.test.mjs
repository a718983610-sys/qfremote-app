import {test} from 'node:test';import assert from 'node:assert/strict';import {setTimeout as delay} from 'node:timers/promises';
import {createClient} from '../sdk.js';import {setup} from '../../../server/ext/lea/test/control-fixture.cjs';
test('cursor-only updates reach the SDK without increasing real image frame count',async t=>{
 const {baseUrl,issue,b}=await setup(t);const {key}=await issue();const cursors=[];
 const c=createClient({baseUrl,apiKey:key,onCursor:e=>cursors.push(e)});await c.openControl();
 const frames=c.frames();await frames.next();const before=b.session.fastMetrics.frameCount;
 const next=frames.next();b.session.kvm._feedBinary(Buffer.from([0,88,0,5,3]));
 b.session.kvm._feedBinary(Buffer.from([0,88,0,5,14]));
 for(let n=0;n<100&&cursors.filter(e=>!e.reset).length<2;n++)await delay(10);
 assert.deepEqual(cursors.filter(e=>!e.reset).map(e=>e.shape),['pointer','none']);
 assert.equal(cursors.at(-1).hostPositionKnown,false);assert.equal(b.session.fastMetrics.frameCount,before);
 await c.close();await next;await frames.return();
});
