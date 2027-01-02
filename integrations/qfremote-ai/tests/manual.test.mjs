import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {setup,device} from '../../../server/ext/lea/test/control-fixture.cjs';
const run=promisify(execFile);
test('the printed example and both distributed examples run with only the new bearer, never the owner cookie', async t=>{
  const {baseUrl,issue,call,b}=await setup(t);
  const first=await issue();
  const next=await call('/keys',null,null,{replace_key_id:first.key_id});
  const env={QFR_API_KEY:next.key,QFR_BASE_URL:baseUrl,QFR_KEY_ID:next.key_id,QFR_DEVICE_ID:device,QFR_ACCOUNT_ID:'alice'};
  const script=next.manual.split("import { randomUUID }")[1].split('\n\n')[0];
  assert.ok(script.includes("'/execute'"));
  const probe=("import { randomUUID }"+script).replace('https://app.qfremote.top',baseUrl);
  for (const [args,expected] of [
    [['--input-type=module','-e',probe],/SUCCEEDED|sys.ping/],
    [[fileURLToPath(new URL('../examples/list-keys.js',import.meta.url))],/active/],
    [[fileURLToPath(new URL('../examples/observe.js',import.meta.url))],/frame/]]) {
    const {stdout,stderr}=await run(process.execPath,args,{env,timeout:8000});
    assert.match(stdout,expected);
    assert.ok(![first.key,next.key].some(k=>(stdout+stderr).includes(k)));
  }
  assert.equal(b.session,null);
  assert.equal((await call('/me',first.key)).status,401);
});
