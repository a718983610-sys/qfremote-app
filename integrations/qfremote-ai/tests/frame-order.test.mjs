import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '../sdk.js';
import {setup} from '../../../server/ext/lea/test/control-fixture.cjs';

for(const references of [true,false])test(`late pictures cannot rewind the display (rect refs ${references})`,async t=>{
  const {baseUrl,issue}=await setup(t);const {key}=await issue();let streams=0;
  const frame=seq=>JSON.stringify({type:'frame',frame:{seq,width:100,height:100,current:true,complete:true,
    rects:[{x:0,y:0,w:100,h:100,jpegBase64:'YmFzZQ=='}]}})+'\n';
  const c=createClient({baseUrl,apiKey:key,tileReferences:references,fetchImpl:async(url,opts)=>{
    if(!url.endsWith('/control/stream'))return fetch(url,opts);
    streams++;
    return new Response(streams===1?frame(5)+frame(4):frame(6),
      {headers:references&&streams===1?{'X-QFR-Frame-Format':'rect-refs-v1'}:{}});
  }});
  await c.openControl();const frames=c.frames();
  try{
    assert.equal((await frames.next()).value.seq,5);
    assert.equal((await frames.next()).value.seq,6,'old picture must trigger resubscription instead of being painted');
    assert.equal(streams,2);
  }finally{await frames.return();await c.close();}
});
