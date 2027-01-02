'use strict';
// Kept under the old filename for existing scripts. A bearer can inspect
// only its own public record, never a different key or the user's cookie.
const { createClient } = require('../sdk');
async function main() {
  const client=createClient({
    baseUrl:process.env.QFR_BASE_URL || process.env.QF_BASE || 'https://app.qfremote.top',
    apiKey:process.env.QFR_API_KEY || process.env.QF_API_KEY,
    deviceId:process.env.QFR_DEVICE_ID,accountId:process.env.QFR_ACCOUNT_ID,keyId:process.env.QFR_KEY_ID,
  });
  const {status,json}=await client.connect();
  if (status!==200) throw Error(json?.code || 'HTTP '+status);
  const {key_id,device_scope,pro,quota_remaining,expires_at}=json.record;
  console.log(JSON.stringify({key_id,device_id:device_scope,pro,quota_remaining,expires_at,status:json.record.status}));
  await client.close();
}
main().catch(e=>{console.error(e.code || e.message);process.exitCode=1;});
