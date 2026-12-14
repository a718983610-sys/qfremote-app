// Local status broadcaster, packaged preload and toolbar. No watchdog run, devices or network.
import {runInNewContext} from 'node:vm';
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

const base = new URL('../../../windows/',import.meta.url);
const preload = readFileSync(new URL('toolbar-preload.js',base),'utf8');
const main = readFileSync(new URL('main.js',base),'utf8');
const start = main.indexOf('function broadcastConnStatus(state, info)');
const end = main.indexOf('\n}',start);
if (start < 0 || end < start) throw Error('No toolbar status broadcaster');
const display = main.slice(start,end+2);

async function notify(page,state,info,snapshot) {
  const packets = [];
  const toolbarView = {webContents:{isDestroyed:()=>false,send:(key,data)=>packets.push([key,data])}};
  const watchdog = snapshot === undefined ? null : {
    getAttemptInfo() {
      if (snapshot === 'unavailable') throw Error('no local snapshot');
      return snapshot;
    }
  };
  runInNewContext(display+'\nbroadcastConnStatus(state, info);',
    {toolbarView,watchdog,state,info},{timeout:500});
  expect(packets).toHaveLength(1);
  await page.evaluate(([key,data]) => deliver(key,data),packets[0]);
  return packets[0][1];
}

test.beforeEach(async ({page}) => {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.setViewportSize({width:2000,height:52});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript({content:`(() => {
    window.faults = [];
    addEventListener('error', e => faults.push(e.message));
    addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
    const handlers = new Map();
    const reads = {'qf-version':'3.0.0','qf-autolaunch-get':false,'qf-ui-state':{zoomPercent:100},
      'qf-probe-get':null,'qf-update-get':null};
    window.deliver = (key, data) => handlers.get(key)({},data);
    const require = name => {
      if (name !== 'electron') throw Error('unexpected preload import');
      return {
        contextBridge:{exposeInMainWorld(key, value) {window[key] = value;}},
        ipcRenderer:{
          on(key, fn) { handlers.set(key, fn); },
          send(key) { faults.push('unexpected action: '+key); },
          async invoke(key) {
            if (!Object.hasOwn(reads,key)) throw Error('unexpected read: '+key);
            return reads[key];
          }
        }
      };
    };
    ${preload}
  })();`});
  await page.goto(new URL('toolbar.html',base).href);
});
test.afterEach(async ({page}) => {expect(await page.evaluate(() => faults)).toEqual([]);});

test('An initial status precedes any attempt; only the subsequent count is displayed',async ({page}) => {
  const status = page.locator('#status'), cancel = page.locator('#statusCancel');
  await notify(page,'reconnecting');
  await expect(status).toHaveAccessibleName('正在重连');
  await expect(cancel).toBeVisible();
  await cancel.focus();
  await notify(page,'reconnecting',{attempt:2,maxAttempts:5,reconnecting:true});
  await expect(page.locator('#statusTx')).toHaveText('正在重连（第 2 次 / 共 5 次）');
  await expect(status).toHaveAttribute('title','正在重连（第 2 次 / 共 5 次）');
  await expect(cancel).toBeFocused();
  await notify(page,'ok');
  await expect(status).toBeHidden();
  await expect(page.locator('#statusTx')).toBeEmpty();
  await expect(cancel).toBeHidden();
});

test('Do not reuse the previous count for legacy, incomplete or contradictory progress',async ({page}) => {
  const status = page.locator('#status');
  await notify(page,'reconnecting',{attempt:3,maxAttempts:4});
  await expect(status).toHaveAccessibleName('正在重连（第 3 次 / 共 4 次）');
  await page.evaluate(() => deliver('qf-conn-status','reconnecting'));
  await expect(status).toHaveAccessibleName('正在重连');
  for (const extra of [{reconnecting:false},{cancelled:true},{stale:true}]) {
    await notify(page,'reconnecting',{attempt:3,maxAttempts:4,...extra});
    await expect(status).toHaveAccessibleName('正在重连');
  }
  for (const [attempt,maxAttempts] of [[undefined,5],[2,undefined],[0,5],[-1,5],[2.5,5],
      [3,2],['2',5],[1,'4'],[1,2.5],[1,Number.MAX_SAFE_INTEGER+1]]) {
    await notify(page,'reconnecting',{attempt,maxAttempts});
    await expect(status).toHaveAccessibleName('正在重连');
  }
});

test('A terminal receipt reports its own exhausted count, even if the last update was missed',async ({page}) => {
  await notify(page,'reconnecting',{attempt:1,maxAttempts:3});
  const receipt = await notify(page,'reconnect-failed',undefined,
    {attempt:3,maxAttempts:3,stopped:true,cancelled:false,extra:'not for display'});
  await expect(page.locator('#status')).toHaveAccessibleName('重连失败（已试 3 次），请点“连接”手动重试');
  await expect(page.locator('#statusCancel')).toBeHidden();
  expect(receipt).toEqual({state:'reconnect-failed',attempt:3,maxAttempts:3});
});

test('Unavailable or inconsistent terminal receipts never imply five tries / narrow toolbar',async ({page}) => {
  await page.setViewportSize({width:900,height:52});
  const full = {attempt:5,maxAttempts:5,stopped:true,cancelled:false};
  for (const snapshot of [undefined,'unavailable',{...full,cancelled:true},{...full,stopped:false},
      {...full,attempt:2},{...full,attempt:'5'},{...full,attempt:0,maxAttempts:0}]) {
    await notify(page,'reconnect-failed',undefined,snapshot);
    const status = page.locator('#status');
    await expect(status).toHaveAccessibleName('重连失败，请点“连接”手动重试');
    await expect(page.locator('#statusShort')).toHaveText('重连失败');
    await expect(status).toBeInViewport({ratio:1});
    await expect(page.locator('#statusCancel')).toBeHidden();
  }
});

test('Stopping still gives the existing localized reason; cancellation hides the row',async ({page}) => {
  await notify(page,'reconnecting',{attempt:1,maxAttempts:5});
  await notify(page,'reconnect-stopped',{reason:'QFR_BINDING_CHANGED'});
  await expect(page.locator('#status')).toHaveAccessibleName('重连已停（设备已换绑），请重新登录');
  await expect(page.locator('#statusCancel')).toBeHidden();
  await notify(page,'reconnect-cancelled');
  await expect(page.locator('#status')).toBeHidden();
  await expect(page.locator('#status')).toHaveAttribute('title','');
});
