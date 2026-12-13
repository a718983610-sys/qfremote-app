'use strict';
// All data are ephemeral fixtures. The injected responder never opens a socket.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGlmImageModerator } = require('./profile-imagemod.js');

for (const [name,cfg,allowed] of [
  ['legacy on', {enabled:true}, true],
  ['legacy off', {enabled:false}, false],
  ['neither', {}, false],
  ['avatar alone', {enabled:false,imageModEnabled:true}, true],
  ['avatar only without legacy flag',{imageModEnabled:true}, true],
  ['explicit off overrides support on', {enabled:true,imageModEnabled:false}, false],
  ['both enabled', {enabled:true,imageModEnabled:true}, true],
  ['malformed explicit value fails closed', {enabled:true,imageModEnabled:'true'}, false],
  ['explicit null fails closed', {enabled:true,imageModEnabled:null}, false],
]) {
  test(name, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'avatar-switch-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const configPath=path.join(dir,'cfg'), keyPath=path.join(dir,'synthetic-placeholder');
    fs.writeFileSync(configPath, JSON.stringify(cfg));
    fs.writeFileSync(keyPath, 'not-a-real-key');
    let calls=0;
    const check = createGlmImageModerator({configPath,keyPath,fetchImpl: async ()=>{
      calls++;
      return {status:200,json:async()=>({choices:[{message:{content:'{"usable":true}'}}]})};
    }});
    const input={bytes:Buffer.from('fixture'),mime:'image/png'};
    if (allowed) assert.deepEqual(await check(input),{usable:true});
    else await assert.rejects(check(input),/disabled or key missing/);
    assert.equal(calls, allowed ? 1 : 0);
  });
}
