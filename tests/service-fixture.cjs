'use strict';
// Test-only entry-point adapter. Execute unchanged service source with fake MC,
// temporary config/data, loopback HTTP and tracked timers. TLS/MC are not covered.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { createRequire } = require('node:module');
const { EventEmitter, once } = require('node:events');

async function serviceFixture(t, relative, configEnv, options = {}) {
  const filename = path.resolve(__dirname, '..', relative);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-service-'));
  const commands = [], timers = new Set(), servers = [], logs = [];
  const users = options.users || ['alice001', 'bob00001'];
  class FakeMeshSocket extends EventEmitter {
    constructor(_url, init) {
      super();
      const auth = (init.headers['x-meshauth'] || '').split(',');
      this.user = Buffer.from(auth[0] || '', 'base64').toString();
      if (init.headers.Cookie && options.consoleUser) this.user = options.consoleUser;
      const password = Buffer.from(auth[1] || '', 'base64').toString();
      queueMicrotask(() => {
        if (init.headers.Cookie && options.consoleUnavailable) return this.emit('error', new Error('fixture-offline'));
        if (password === 'wrong-password') return this.emit('error', new Error('fixture-rejected'));
        this.emit('open');
        this.emit('message', JSON.stringify({ action: 'userinfo', userinfo: { _id: 'user//' + this.user, name: this.user, siteadmin: 0, creation: Math.floor(Date.now() / 1000) - 7200 } }));
      });
    }
    send(raw) {
      const cmd = JSON.parse(raw); commands.push(cmd);
      queueMicrotask(() => this.emit('message', JSON.stringify(cmd.action === 'users'
        ? { action: 'users', users: users.map(name => ({ _id: 'user//' + name, name, siteadmin: 0, creation: Math.floor(Date.now() / 1000) - 7200 })) }
        : { action: cmd.action, responseid: cmd.responseid, result: options.result || 'ok' })));
    }
    close() { this.emit('close'); }
  }
  const config = { bind: '127.0.0.1', dataDir: dir, stateFile: path.join(dir, 'state.json'), logFile: path.join(dir, 'service.log'), accountsFile: path.join(dir, 'accounts.jsonl'), tlsKey: path.join(dir, 'tls-fixture'), tlsCert: path.join(dir, 'tls-fixture'), svcUser: 'fixture-service', svcPass: 'fixture-password', mcUrl: 'ws://fixture.invalid', adminToken: 'fixture-admin', cookieSecure: false, ...options.config };
  fs.writeFileSync(config.tlsKey, 'not a certificate; HTTP adapter only');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'mirror.json'), '{}');
  const realRequire = createRequire(filename);
  function createServer(...args) {
    const server = http.createServer(args.at(-1));
    const listen = server.listen.bind(server);
    server.listen = (...a) => listen(0, '127.0.0.1', typeof a.at(-1) === 'function' ? a.at(-1) : undefined);
    servers.push(server); return server;
  }
  const isolatedHttp = { ...http, createServer, request() { throw new Error('test fixture blocks service outbound HTTP'); } };
  const module = { exports: {} };
  const sandbox = {
    module, exports: module.exports, __dirname: path.dirname(filename), __filename: filename,
    Buffer, URL, URLSearchParams, Date, Promise, setImmediate, clearImmediate,
    process: { env: { [configEnv]: path.join(dir, 'config.json'), QFLIC_SECRET_FILE: path.join(dir, 'absent-internal-token'), QFLIC_MIRROR_FILE: path.join(dir, 'mirror.json'), ...(options.registrationExcludedIPs ? {QFR_REGISTRATION_EXCLUDED_IPS: options.registrationExcludedIPs} : {}) }, pid: process.pid },
    console: { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    setTimeout(fn, ms, ...a) { const id = setTimeout(fn, ms, ...a); timers.add(id); return id; },
    setInterval(fn, ms, ...a) { const id = setInterval(fn, ms, ...a); timers.add(id); return id; },
    clearTimeout, clearInterval,
    require(id) {
      if (id === 'http' || id === 'https') return isolatedHttp;
      if (id === 'ws' || id === '/opt/meshcentral/node_modules/ws') return FakeMeshSocket;
      if (id === './feedback.js') return { createFeedback: () => ({}) };
      return realRequire(id);
    },
  };
  t.after(async () => {
    for (const id of timers) { clearTimeout(id); clearInterval(id); }
    for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  new vm.Script(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.__start = main;', { filename }).runInNewContext(sandbox);
  module.exports.__start();
  const server = servers[0];
  if (!server.listening) await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(route, { method = 'GET', body, cookie, headers = {} } = {}) {
    const response = await fetch(base + route, { method, headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    const raw = await response.text(); let json = null;
    try { json = JSON.parse(raw); } catch {}
    return { status: response.status, json, raw, headers: response.headers, cookie: response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
  }
  return { dir, request, commands, logs };
}
module.exports = { serviceFixture };
