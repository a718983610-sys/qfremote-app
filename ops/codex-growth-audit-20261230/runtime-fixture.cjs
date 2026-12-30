'use strict';
// Isolated process fixtures. Only paths, hash/privileged transports, and ports
// are replaced. HTTP dispatchers, WebSocket commands and durable writers run.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), https = require('node:https');
const crypto = require('node:crypto'), Module = require('node:module'), vm = require('node:vm');
const { fork, spawnSync } = require('node:child_process'), { once, EventEmitter } = require('node:events');
const root = path.resolve(__dirname, '../..');
const sha = v => crypto.createHash('sha256').update(v).digest('hex');
const at = Date.parse('2026-12-01T00:00:00Z'), token = 'e'.repeat(48);
function compile(file, transform = s => s, overrides = {}) {
  const mod = new Module(file, module); mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  const original = mod.require.bind(mod); mod.require = name => Object.hasOwn(overrides, name) ? overrides[name] : original(name);
  mod._compile(transform(fs.readFileSync(file, 'utf8')), file); return mod.exports;
}
async function applyRoot(dir, spool) {
  const filename = path.join(root, 'server/loginshim/apply-pass.js');
  const map = file => typeof file !== 'string' ? file :
    file.startsWith('/opt/meshcentral/meshcentral-data') ? path.join(dir, 'mc') + file.slice('/opt/meshcentral/meshcentral-data'.length) :
    file.startsWith('/var/backups/qfremote/manual') ? path.join(dir, 'backups') + file.slice('/var/backups/qfremote/manual'.length) : file;
  const mapped = new Proxy(fs, { get(target, name) {
    if (['copyFileSync','renameSync'].includes(name)) return (a,b,...args) => target[name](map(a), map(b), ...args);
    if (['openSync','readFileSync','writeFileSync','appendFileSync','mkdirSync','statSync','lstatSync','unlinkSync'].includes(name)) return (a,...args) => target[name](map(a),...args);
    return typeof target[name] === 'function' ? target[name].bind(target) : target[name];
  } });
  let status = 0, stdout = '';
  const localRequire = Module.createRequire(filename);
  try {
    await vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      Buffer, Date, process: { pid: process.pid, argv: [process.execPath, filename, spool],
        exit: code => { status = code; throw Error('fixture root exited'); } },
      console: { log: (...args) => { stdout += args.join(' ') + '\n'; }, error: (...args) => { stdout += args.join(' ') + '\n'; } },
      require: name => name === 'fs' ? mapped : name === 'net' ? { connect() {
        const s = new EventEmitter(); s.destroy = () => {};
        queueMicrotask(() => s.emit('error', Error('isolated MeshCentral is stopped'))); return s;
      } } : localRequire(name),
    });
  } catch (error) { if (!status) throw error; }
  return { status, stdout };
}
async function fullSocial(dir,svc,cert,key){
  const sessionRows={own:{user:'alice123',exp:at+86400000},peer:{user:'bob12345',exp:at+86400000}};
  const state=require(path.join(root,'server/friends/server')).newState();state.sessions=structuredClone(sessionRows);
  fs.writeFileSync(path.join(dir,'friends-sessions.json'),JSON.stringify(state));
  const chatPath=path.join(root,'server/friends/chat/chat-server.js');
  const chat=compile(chatPath,s=>s+'\nmodule.exports.__empty=emptyData;').__empty();chat.sessions=structuredClone(sessionRows);
  fs.writeFileSync(path.join(dir,'chat-sessions.json'),JSON.stringify(chat));
  fs.mkdirSync(path.join(dir,'forum'),{recursive:true});
  fs.writeFileSync(path.join(dir,'forum/sessions.json'),JSON.stringify(sessionRows));
  fs.writeFileSync(path.join(dir,'forum/profiles.json'),JSON.stringify({alice123:{accountBad:false,accountStatus:'ok'}}));
  const friendsCfg={...svc,tlsCert:cert,tlsKey:key,port:0,bind:'127.0.0.1',
    stateFile:path.join(dir,'friends-sessions.json'),logFile:path.join(dir,'friends.log'),sharesLogFile:path.join(dir,'shares.log'),
    friendsFile:path.join(dir,'friends.json'),chatDataFile:path.join(dir,'chat-sessions.json'),chatLogFile:path.join(dir,'chat.log')};
  const forumCfg={...svc,port:0,bind:'127.0.0.1',dataDir:path.join(dir,'forum'),logFile:path.join(dir,'forum.log'),modLogFile:path.join(dir,'forum-mod.log'),cookieSecure:false};
  fs.writeFileSync(path.join(dir,'friends-config.json'),JSON.stringify(friendsCfg));
  fs.writeFileSync(path.join(dir,'forum-config.json'),JSON.stringify(forumCfg));
  process.env.QFFRD_CONFIG=path.join(dir,'friends-config.json');process.env.QFFORUM_CONFIG=path.join(dir,'forum-config.json');
  let friendsServer,forumServer;
  const createTLS=https.createServer;
  https.createServer=(...args)=>{friendsServer=createTLS(...args);const listen=friendsServer.listen.bind(friendsServer);
    friendsServer.listen=(port,host,callback)=>listen(0,'127.0.0.1',callback);return friendsServer;};
  compile(path.join(root,'server/friends/server.js'),s=>s+'\nmodule.exports.__start=main;').__start();https.createServer=createTLS;
  await once(friendsServer,'listening');
  const createHTTP=http.createServer;
  http.createServer=(...args)=>{forumServer=createHTTP(...args);const listen=forumServer.listen.bind(forumServer);
    forumServer.listen=(port,host,callback)=>listen(0,'127.0.0.1',callback);return forumServer;};
  compile(path.join(root,'server/forum/server.js'),s=>s+'\nmodule.exports.__start=main;').__start();http.createServer=createHTTP;
  await once(forumServer,'listening');
  fs.symlinkSync(path.join(dir,'forum/sessions.json'),path.join(dir,'forum-sessions.json'));
  return{friends:{port:friendsServer.address().port},forum:{port:forumServer.address().port}};
}
async function worker(dir, options) {
  let clock = at, rootCalls = 0, creates = 0, failCreate = false, failClose = false,failSocial=false;
  Date.now = () => clock;
  for (const name of ['data','lic','mc','shim']) fs.mkdirSync(path.join(dir,name), { recursive: true });
  const licModule = require(path.join(root, 'server/ext/license-core'));
  const originalCore = licModule.createLicenseCore;
  licModule.createLicenseCore = opts => originalCore({ ...opts, mirrorFile: path.join(dir,'mirror') });
  const { createLicenseCore } = licModule;
  const lic = createLicenseCore({ dir: path.join(dir,'lic'), allowEmptyState: true, registrationServerIPs: [], mirrorFile: path.join(dir,'mirror'), clock: () => clock });
  lic.registerSuccess('alice123','', '', clock);
  lic.registerSuccess('bob12345','', '', clock);
  lic.grantProDays('alice123', 30, 'paid', clock, { grantId: 'fixture-paid-pro' });
  fs.writeFileSync(path.join(dir,'lic/internal.secret'), 'fixture-secret');
  process.env.QFLIC_SECRET_FILE=path.join(dir,'lic/internal.secret');
  fs.writeFileSync(path.join(dir,'lic/config.json'), JSON.stringify({ shadow: true, testUsers: [], registrationServerIPs: [] }));
  const db = path.join(dir,'mc/meshcentral.db');
  const users = ['alice123','bob12345'].map(name => ({ _id: 'user//' + name, name, type: 'user', creation: clock/1000,
    salt: 'old-salt', hash: 'old-hash', siteadmin: 0 }));
  fs.writeFileSync(db, users.map(JSON.stringify).join('\n') + '\n');
  fs.writeFileSync(path.join(dir,'data/sessions.json'), JSON.stringify(Object.fromEntries(['alice123','bob12345'].map(name =>
    [sha('session-' + name), { user: name, siteadmin: 0, exp: clock + 86400000 }]))));
  fs.writeFileSync(path.join(dir,'data/points.json'), JSON.stringify({ users: {
    alice123: { totalSeconds:0, byDay:{}, earn:{checkinDay:'',v:1,balance:5000,ledger:[],days:{},earnDayHigh:'2026-12-01'} },
    bob12345: { totalSeconds:0, byDay:{}, earn:{checkinDay:'',v:1,balance:37,ledger:[],days:{},earnDayHigh:'2026-12-01'} } } }));
  fs.writeFileSync(path.join(dir,'shim/appeals.json'), JSON.stringify({ appeals: [{
    id: 'fixture-reset', username: 'alice123', key: 'alice123', status: 'approved', token,
    tokenPurpose: 'password-reset', tokenIssuedAt: clock - 1000, tokenExpiresAt: clock + 60000 }] }));
  fs.writeFileSync(path.join(dir,'shim/freeze.json'), JSON.stringify({ accounts: {
    alice123: { frozen: true, fails: 5, day: '2026-12-01' },
    bob12345: { frozen: true, fails: 5, day: '2026-12-01' } } }));
  const apiDesk = require(path.join(root,'server/ext/product-session/api-key-desk.cjs')).createApiKeyDesk({
    dataDir: path.join(dir,'data'), lookupDevice: account => ({ lookup: true, owner: account, bound: true,
      deviceId: sha('fixture-device-token'), tokenHash: sha('fixture-device-token') }),
  });
  const api = apiDesk.generate('alice123', sha('fixture-device-token'), 'fixture-device-token');
  const { WebSocketServer } = require('ws');
  const ws = new WebSocketServer({ host: '127.0.0.1', port: 0 }); await once(ws, 'listening');
  ws.on('connection', socket => {
    socket.send(JSON.stringify({ action: 'userinfo', userinfo: users[0] }));
    socket.on('message', raw => {
      const cmd = JSON.parse(raw);
      if (cmd.action === 'users') return socket.send(JSON.stringify({ action: 'users', users }));
      if (cmd.action === 'edituser') return socket.send(JSON.stringify({ responseid: cmd.responseid, result: failClose ? 'denied' : 'ok' }));
      if (cmd.action === 'adduser') {
        creates++;
        if (failCreate) return socket.send(JSON.stringify({ action: 'adduser', responseid: cmd.responseid, result: 'temporarily unavailable' }));
        const id = 'user//' + cmd.username;
        if (users.some(u => u._id === id)) return socket.send(JSON.stringify({ action: 'adduser', responseid: cmd.responseid, result: 'User already exists' }));
        const u = { _id: id, name: cmd.username, type: 'user', creation: clock/1000, salt: 'registration-salt', hash: 'registration-hash', siteadmin: 0 };
        users.push(u); fs.appendFileSync(db, JSON.stringify(u) + '\n');
        socket.send(JSON.stringify({ action: 'adduser', responseid: cmd.responseid, result: 'ok' }));
      }
    });
  });
  const cert = path.join(dir,'cert.pem'), key = path.join(dir,'key.pem');
  const certResult = spawnSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,
    '-days','1','-subj','/CN=localhost'], { stdio:'ignore' });
  if (certResult.status !== 0) throw Error('openssl fixture failed');
  const svc = { svcUser: 'fixture-svc', svcPass: 'fixture-svc-password', mcUrl: 'ws://127.0.0.1:' + ws.address().port };
  const {friends,forum}=await fullSocial(dir,svc,cert,key);
  const originalRead = fs.readFileSync;
  fs.readFileSync = function(file, ...args) {
    return file === '/opt/qfremote-register/config.json' ? JSON.stringify(svc) : originalRead.call(fs,file,...args);
  };
  Object.assign(process.env, {
    QFEXT_NO_LISTEN: '1', QFLIC_DIR: path.join(dir,'lic'), QFEXT_DATA_DIR: path.join(dir,'data'),
    QFEXT_MC_DATA_DIR: path.join(dir,'mc'), QFEXT_DB_FILE: db, QFEXT_MC_URL: svc.mcUrl,
    QFEXT_SOCIAL_URL:'https://127.0.0.1:'+friends.port,QFEXT_FORUM_URL:'http://127.0.0.1:'+forum.port,
    QFR_REGISTRATION_EXCLUDED_IPS: '203.0.113.1', QFEXT_APPEALS_FILE: path.join(dir,'shim/appeals.json'), QFLIC_SECRET_FILE: path.join(dir,'lic/internal.secret'),
  });
  if (options.launched) process.env.QF_GROWTH_LAUNCHED = '1'; else delete process.env.QF_GROWTH_LAUNCHED;
  const ext = require(path.join(root,'server/ext/server')).createExtServer();
  ext.listen(0,'127.0.0.1'); await once(ext,'listening'); const extPort = ext.address().port;
  const originalRequest = http.request;
  http.request = function(opts,...args) {
    if (opts && typeof opts === 'object' && opts.hostname === '127.0.0.1' && opts.port === 8448) opts = { ...opts, port: extPort };
    if(failSocial&&opts&&typeof opts==='object'&&String(opts.path||'').includes('recovery-sessions')) opts={...opts,port:1};
    return originalRequest.call(http,opts,...args);
  };
  let registerServer;
  const cfg = { ...svc, port: 0, bind: '127.0.0.1', tlsKey: key, tlsCert: cert,
    stateFile: path.join(dir,'register-state.json'), accountsFile: path.join(dir,'accounts.jsonl'), logFile: path.join(dir,'register.log') };
  fs.writeFileSync(path.join(dir,'reg-config.json'),JSON.stringify(cfg)); process.env.QFREG_CONFIG = path.join(dir,'reg-config.json');
  const createTLS = https.createServer;
  https.createServer = (...args) => {
    registerServer = createTLS(...args); const listen=registerServer.listen.bind(registerServer);
    registerServer.listen=(port,host,callback)=>listen(0,'127.0.0.1',callback); return registerServer;
  };
  compile(path.join(root,'server/register/server.js'), s => s + '\nmodule.exports.__start=main;').__start();
  https.createServer = createTLS; await once(registerServer,'listening');
  let shimServer;
  const fakeHttp = { ...http, createServer(...args) {
    shimServer = http.createServer(...args); const listen = shimServer.listen.bind(shimServer);
    shimServer.listen = (port,host,cb) => listen(0,'127.0.0.1',cb); return shimServer;
  } };
  const cp = { ...require('node:child_process'), execFile(command,args,opts,callback) {
    if (command !== 'sudo' || args[1] !== '/usr/local/bin/qfremote-appeal-setpass') throw Error('unexpected privileged request');
    rootCalls++; applyRoot(dir,path.join(dir,'shim/reset-spool',args[2] + '.json'))
      .then(r => callback(r.status ? Error('isolated writer failed') : null,r.stdout)).catch(callback);
  } };
  compile(path.join(root,'server/loginshim/server.js'), s => s.replace(
    "const DATA_DIR = '/opt/qfremote-loginshim/data';", 'const DATA_DIR = ' + JSON.stringify(path.join(dir,'shim')) + ';'), {
      http: fakeHttp, child_process: cp,
      '/opt/meshcentral/node_modules/meshcentral/pass.js': { hash: (password,cb) => cb(null,'fixture-salt',sha(password)) },
    });
  await once(shimServer,'listening');
  process.on('message', async message => {
    try {
      if (message.clock != null) clock = message.clock;
      if (message.failClose != null) failClose = message.failClose;
      if (message.failCreate != null) failCreate = message.failCreate;
      if (message.failSocial != null) failSocial = message.failSocial;
      if (message.api) {
        const read = require(path.join(root,'server/ext/product-session/api-key-desk.cjs')).createApiKeyDesk({ dataDir: path.join(dir,'data') });
        return process.send({ id: message.id, value: read.verify('alice123',api.id,api.secret) });
      }
      process.send({ id: message.id, value: { clock, rootCalls, creates } });
    } catch (e) { process.send({ id: message.id, error: String(e.stack) }); }
  });
  process.send({ ready: true, extPort, friendsPort:friends.port,forumPort:forum.port,regPort: registerServer.address().port, shimPort: shimServer.address().port, apiOk: api.ok });
}
async function start(t, options = {}) {
  const os = require('node:os'), dir = fs.mkdtempSync(path.join(os.tmpdir(),'growth-runtime-'));
  const child = fork(__filename, [dir, JSON.stringify(options)], { execArgv: [], stdio: ['ignore','pipe','pipe','ipc'] });
  let output = ''; child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { const done = once(child,'exit'); child.kill('SIGKILL'); await done; } fs.rmSync(dir,{recursive:true,force:true}); });
  const ready = await Promise.race([once(child,'message').then(([m]) => m), once(child,'exit').then(() => { throw Error(output); })]);
  if (!ready.ready) throw Error(JSON.stringify(ready) + output);
  let sequence=0;
  const control = data => new Promise((resolve,reject) => {
    const id=++sequence;
    const on = m => { if (m.id === id) { child.off('message',on); m.error ? reject(Error(m.error)) : resolve(m.value); } };
    child.on('message',on); child.send({ ...data,id });
  });
  return { ...ready, dir, control };
}
function request(port, route, { tls=false, body, user, secret=false, raw=false } = {}) {
  return new Promise((resolve,reject) => {
    const data = body == null ? null : raw ? String(body) : JSON.stringify(body);
    const req=(tls?https:http).request({ hostname:'127.0.0.1', port, path:route, method: data == null?'GET':'POST',
      rejectUnauthorized:false, headers: { ...(data == null?{}:{'content-type':raw?'application/x-www-form-urlencoded':'application/json','content-length':Buffer.byteLength(data)}),
        ...(tls?{'x-forwarded-for':'8.8.8.8',cookie:'qfr_did=fixture-registration-device'}:{}),
        ...(user?{cookie:'qfr_ext=session-'+user}:{}), ...(secret?{'x-qf-internal-secret':'fixture-secret'}:{}) } },
      res => { let text='';res.on('data',d=>{text+=d;});res.on('end',()=>{let out;try{out=JSON.parse(text);}catch{out=text;}resolve({status:res.statusCode,out});}); });
    req.on('error',reject);if(data!=null)req.write(data);req.end();
  });
}
if (require.main === module) worker(process.argv[2],JSON.parse(process.argv[3])).catch(e=>{console.error(e);process.exit(1);});
else module.exports={start,request,applyRoot,at,token,sha};
