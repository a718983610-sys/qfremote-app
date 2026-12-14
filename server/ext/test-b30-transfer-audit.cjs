'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('real GET audit: empty, owner-only, broken ledger 503, recovery without mutation', { timeout: 18000 }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qf-audit-b30-'));
  const dir = name => { const value = path.join(tmp, name); fs.mkdirSync(value); return value; };
  const lic = dir('lic'), data = dir('data');
  const ledger = path.join(lic, 'transfer-audit.jsonl');
  fs.writeFileSync(path.join(lic, 'state.json'), JSON.stringify({ version:1, accounts:{}, keys:{}, keyStrHashes:{} }));
  const token = randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(data, 'sessions.json'), JSON.stringify({
    [createHash('sha256').update(token).digest('hex')]:{ user:'audit-test', siteadmin:0, exp:Date.now()+120000 }
  }));
  const env = {...process.env, QFLIC_DIR:lic, QFEXT_DATA_DIR:data, QFEXT_DIR:dir('ext'), QFEXT_LEA_DIR:dir('lea'),
    QFEXT_MC_DATA_DIR:dir('mc'), QFEXT_BIND:'127.0.0.1', QFEXT_PORT:'0'};
  delete env.QFEXT_NO_LISTEN;
  // Observe the actual ephemeral listener without reserving then releasing a port.
  const entry = path.join(__dirname, 'server.js');
  const proc = spawn(process.execPath, ['-e', `
    const http = require('node:http'), create = http.createServer;
    http.createServer = (...args) => {
      const server = create(...args);
      server.once('listening', () => console.log('AUDIT-PORT=' + server.address().port));
      return server;
    };
    require(${JSON.stringify(entry)});
  `], { env, stdio:['ignore','pipe','pipe'] });
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exit = once(proc,'exit'); proc.kill(); await exit;
    }
    fs.rmSync(tmp,{recursive:true,force:true});
  });
  let stderr = ''; proc.stderr.on('data', c => { stderr = (stderr + c).slice(-3000); });
  const port = await new Promise((resolve,reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('listener timeout: ' + stderr)), 10000);
    proc.stdout.on('data', c => {
      output = (output + c).slice(-6000);
      const match = output.match(/AUDIT-PORT=(\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    proc.once('error', e => { clearTimeout(timer); reject(e); });
    proc.once('exit', c => { clearTimeout(timer); reject(new Error('server exited '+c+': '+stderr)); });
  });
  const endpoint = 'http://127.0.0.1:' + port + '/license/api/files/audit?limit=1';
  async function get(auth = true) {
    const r = await fetch(endpoint, {signal:AbortSignal.timeout(3000), headers:auth ? {Cookie:'qfr_ext='+token} : {}});
    return [r.status, await r.json()];
  }
  assert.equal((await get(false))[0], 401);
  assert.deepEqual(await get(), [200,{ok:true,audit:[]}]);
  const row = (transferId, username = 'audit-test') => ({transferId, username, filename:'sample.txt', size:0, startedAt:1000, result:'completed'});
  const first = row('first'), own = row('second'), other = row('other','someone-else');
  const good = [first,own,other].map(x => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(ledger,good);
  assert.deepEqual(await get(), [200,{ok:true,audit:[own]}]);
  const invalid = '{broken json\n'+good;
  fs.writeFileSync(ledger,invalid);
  assert.deepEqual(await get(), [503,{ok:false,code:'TRANSFER_AUDIT_UNAVAILABLE'}], 'corruption must not return a partial success');
  assert.equal(fs.readFileSync(ledger,'utf8'),invalid);
  fs.writeFileSync(ledger,'null\n');
  assert.deepEqual(await get(), [503,{ok:false,code:'TRANSFER_AUDIT_UNAVAILABLE'}]);
  fs.unlinkSync(ledger);
  fs.mkdirSync(ledger);
  assert.deepEqual(await get(), [503,{ok:false,code:'TRANSFER_AUDIT_UNAVAILABLE'}], 'read error must not return a fake empty list');
  fs.rmdirSync(ledger);
  fs.writeFileSync(ledger,good);
  assert.deepEqual(await get(), [200,{ok:true,audit:[own]}]);
});
