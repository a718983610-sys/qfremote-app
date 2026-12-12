'use strict';
// Executes the actual two trusted IPC handlers with inert dependencies and no process/IPC/network.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), a = require('node:assert/strict');
const [dir = path.join(__dirname, '..')] = process.argv.slice(2);
const source = fs.readFileSync(path.join(dir, 'main.js'), 'utf8');
function handler(name) {
  const start = source.indexOf("trustedOn('" + name + "',");
  a.notEqual(start,-1); const end = source.indexOf('\n});', start); a.notEqual(end,-1);
  return source.slice(start,end+4);
}
function isolated(mock, changes={}) {
  const handlers = {}, calls = [], env = { updateState:{download:{file:'local-only'}}, forceState:{download:{file:'local-only'}}, installerLaunchPending:false, IS_TEST:false, updateInstallMode:'installed', hasActiveSession:()=>false, trustedOn:(k,f)=>{ handlers[k]=f; }, launchDownloadedInstaller:mock, quitForInstaller:()=>calls.push('quit'), broadcastUpdate:()=>calls.push('soft'), sendForceState:()=>calls.push('force'), shell:{showItemInFolder:()=>calls.push('folder')}, ...changes };
  const ctx = vm.createContext(env);
  vm.runInContext(handler('qf-update-open')+'\n'+handler('qf-force-open'), ctx);
  return { handlers,env,calls };
}
(async () => {
  const result=[];
  async function check(id,f){try{await f(); result.push([id,true]);}catch(e){result.push([id,false,String(e.message).slice(0,200)]);}}
  for (const [key,which] of [['qf-update-open','updateState'],['qf-force-open','forceState']]) {
    await check(key+':await-positive-and-repeated-click', async () => {
      let resolve, started=0;
      const h=isolated(()=>{ started++;return new Promise(r=>{ resolve=r; }); });
      const p=h.handlers[key]();const duplicate=h.handlers[key]();
      a.equal(started,1);a.equal(h.calls.includes('quit'),false);resolve(true);await Promise.all([p,duplicate]);a.equal(h.env[which].phase,'installing');a.equal(h.calls.filter(x=>x==='quit').length,1);
    });
    await check(key+':reject-retain-verified-file-and-retry', async () => {
      let calls=0; const h=isolated(()=>{calls++; return calls===1?Promise.reject(new Error('simulated ENOENT')):Promise.resolve(true);});
      await h.handlers[key]();a.equal(h.calls.includes('quit'),false);a.equal(h.env[which].phase,'downloaded');a.equal(h.env[which].download.file,'local-only');a.ok(h.env[which].error);a.equal(h.env.installerLaunchPending,false);await h.handlers[key]();a.equal(h.env[which].phase,'installing');a.equal(h.calls.filter(x=>x==='quit').length,1);
    });
    await check(key+':sync-error-no-quit',async()=>{const h=isolated(()=>{throw new Error('launch');});await h.handlers[key]();a.equal(h.calls.includes('quit'),false);a.equal(h.env.installerLaunchPending,false);});
  }
  await check('soft-active-session', async()=>{const h=isolated(()=>a.fail('unexpected launch'),{hasActiveSession:()=>true});await h.handlers['qf-update-open']();a.equal(h.calls.includes('quit'),false);a.ok(h.env.updateState.error);});
  await check('soft-portable',async()=>{const h=isolated(()=>a.fail('unexpected launch'),{updateInstallMode:'portable'});await h.handlers['qf-update-open']();a.deepEqual(h.calls,['folder']);});
  console.log(JSON.stringify(result));process.exitCode=result.some(r=>!r[1])?1:0;
})().catch(e=>{console.error(e.message);process.exitCode=1;});
