'use strict';
// The old login path rewrote the lock owner and launched an elevated process.
// No combination of existing registrations may transfer ownership on login.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const a = main.indexOf('async function syncLockOwner(');
const b = main.indexOf('\n}', a);
assert.ok(a >= 0 && b > a);
const source = main.slice(a, b+2);
async function run() {
  const good = JSON.stringify({ownerUsername:'fixture-owner',nodeId:'pc1'});
  const cases = [
    [[good],true], [['\ufeff'+good],true], [[good,good],true], [[],false],
    [[good,'{}'],false], [['{bad'],false], [[good,'{"ownerUsername":"other"}'],false],
    [['{"ownerUsername":"other"}'],false],
  ];
  for (const [files,expected] of cases) {
    const calls = [];
    const verify = vm.runInNewContext(source+'\nsyncLockOwner', {
      IS_TEST:false,lockDeviceJsonPaths:()=>Object.keys(files),
      fs:{existsSync:()=>true,readFileSync:key=>files[key],writeFileSync:()=>calls.push('write')},
      require:name=>{calls.push(name);throw new Error('unexpected process');},
    });
    const r=await verify('fixture-owner');
    assert.equal(r.ok,expected);
    assert.deepEqual(calls,[]);
  }
  const report={pass:true,checked:cases.length};
  if (process.env.QFTEST_OUT) fs.writeFileSync(process.env.QFTEST_OUT,JSON.stringify(report));
  console.log(JSON.stringify(report));
}
run().catch(error=>{console.error(error);process.exitCode=1;});
