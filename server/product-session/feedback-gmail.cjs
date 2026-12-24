'use strict';
const { spawn } = require('node:child_process');
const { randomBytes, createHmac } = require('node:crypto');
const path = require('node:path');
const { createStandalone } = require('./standalone.cjs');
const { loopbackPeer } = require('./feedback-standalone-launch.cjs');

function worker(file, request, signal) {
  return new Promise(resolve => {
    const child = spawn('/usr/bin/python3', ['-I', path.join(__dirname,'feedback-gmail.py'), file],
      {signal, stdio:['pipe','pipe','ignore'],env:{}});
    let data = '';
    child.on('error',()=>resolve(null));
    child.stdin.on('error',()=>resolve(null));
    child.stdout.on('data',chunk=>{data+=chunk; if(data.length>1024)child.kill();});
    child.on('close',code=>{
      try {resolve(!code && !signal.aborted ? JSON.parse(data) : null);}
      catch {resolve(null);}
    });
    child.stdin.end(JSON.stringify(request));
  });
}

function gmailTransport(origin, call) {
  const salt=randomBytes(32);
  const marker=id=>createHmac('sha256',salt).update(id).digest('hex').slice(0,48);
  return {
    origin, verifyPeer:loopbackPeer,
    async deliver(item,signal){
      const id=item.id;
      const result=await call({op:'submit',id,marker:marker(id),item},signal);
      return result?.ok===true && result.id===id;
    },
    async confirmInbox(id,signal){
      const proof=await call({op:'inbox',id,marker:marker(id)},signal);
      return proof?.ok===true && proof.inbox===true && proof.id===id && proof.reference===id
        ? proof : false;
    },
  };
}

async function start([origin,file,mode]) {
  const call=(request,signal)=>worker(file,request,signal);
  if (!(await call({op:'check'},AbortSignal.timeout(3000)))?.ok) throw Error();
  const server=createStandalone({feedback:gmailTransport(origin,call)});
  if(mode==='--check')return console.log('CONFIG_OK mailbox-not-queried');
  if(mode!==undefined)throw Error();
  server.on('error',()=>{process.exitCode=1;console.error('FEEDBACK_START_FAILED');});
  server.listen(8449,'127.0.0.1',()=>console.log('QFR_FEEDBACK_LISTEN 127.0.0.1:8449'));
}
if(require.main===module)start(process.argv.slice(2)).catch(()=>{
  process.exitCode=1;console.error('FEEDBACK_CONFIGURATION_REFUSED');
});
module.exports={gmailTransport};
