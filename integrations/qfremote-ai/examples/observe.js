'use strict';
// Only print metadata from one frame. A snapshot consumes one unit if metered.
const {createClient}=require('../sdk');
async function main() {
  const {QFR_KEY_ID:keyId,QFR_ACCOUNT_ID:accountId,QFR_DEVICE_ID:deviceId,QFR_API_KEY:apiKey}=process.env;
  if (!keyId || !accountId || !deviceId) throw Error('请填写说明书中的三个标识。');
  const c=createClient({baseUrl:process.env.QFR_BASE_URL || 'https://app.qfremote.top',
    apiKey,keyId,accountId,deviceId});
  try {
    const {status,json}=await c.openControl({channel:'auto'});
    if (status!==200) throw Error(json?.code || 'HTTP '+status);
    console.log('channel',json.channel);
    if (json.channel==='video') {
      for await (const frame of c.frames({signal:AbortSignal.timeout(20000)})) {
        console.log('frame',frame.seq,frame.width,frame.height);
        return;
      }
      throw Error('未收到完整画面');
    }
    const snap=await c.frame();
    if (!snap.json?.frame?.current) throw Error(snap.json?.code || '未收到当前画面');
    console.log('frame',snap.json.frame.seq,snap.json.frame.width,snap.json.frame.height);
  } finally {await c.close();}
}
main().catch(e=>{console.error(e.code || e.message);process.exitCode=1;});
