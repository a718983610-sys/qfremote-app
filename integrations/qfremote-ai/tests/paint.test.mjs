import {test} from 'node:test';import assert from 'node:assert/strict';
import {createClient} from '../sdk.js';import {setup} from '../../../server/ext/lea/test/control-fixture.cjs';
test('SDK feeds expanded recipes to a renderer and a decoder failure leaves authorized input usable',async t=>{
 const {baseUrl,issue}=await setup(t);const {key}=await issue();let views=0,disposed=0;
 const wire=n=>JSON.stringify({type:'frame',...(n===2?{baseSeq:1}:{}),frame:{seq:n,width:100,height:100,current:true,complete:true,
   rects:n===2?[0]:[{x:0,y:0,w:100,h:100,jpegBase64:'YmFzZQ=='}]}})+'\n';
 const c=createClient({baseUrl,apiKey:key,fetchImpl:async(url,opts)=>url.endsWith('/control/stream')?
  new Response(wire(1)+wire(2),{headers:{'X-QFR-Frame-Format':'rect-refs-v1'}}):fetch(url,opts)});
 await c.openControl();
 await assert.rejects(c.paint({reset(){},cursor(){},dispose(){disposed++;},async submit(frame){views++;
   assert.equal(frame.rects[0].jpegBase64,'YmFzZQ==');if(frame.seq===2)throw new Error('simulated-decoder-unavailable');}}),/simulated-decoder-unavailable/);
 assert.equal(views,2);assert.equal(disposed,1);assert.equal((await c.input({kind:'key',code:65})).status,202);await c.close();
});
