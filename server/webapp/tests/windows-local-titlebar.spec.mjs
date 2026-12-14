// Local title bar only. Use the two real display payload builders, no native windows or transports.
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const base = new URL('../../../windows/',import.meta.url);
const read = name => readFileSync(new URL(name,base),'utf8');
function extract(filename, from, to) {
  const code = read(filename), start = code.indexOf(from), end = code.indexOf(to,start);
  if (start < 0 || end < start) throw Error('Display payload builder not found: '+filename);
  return code.slice(start,end);
}
const host = extract('desktop-window.js','function state(r, detached)','function release(');
const status = extract('main.js','function sendSessionBarState()', 'function setSessionState(');
async function notify(page, state, frame) {
  const packets = [];
  const bar = {webContents:{isDestroyed:()=>false, send:(key,payload)=>packets.push([key,payload])}};
  const context = {name:'示例窗口'+state, modeLabel:'远程桌面',state};
  if (frame) {
    const r = {bar, context, host:{isMaximized:()=>!!frame.maximized, isFullScreen:()=>!!frame.fullScreen}};
    runInNewContext(host+'\nstate(r, detached);',{r,detached:frame.detached},{timeout:500});
  } else {
    runInNewContext(status+'\nsendSessionBarState();',{sessionBarView:bar,sessionCtx:context},{timeout:500});
  }
  expect(packets).toHaveLength(1);
  await page.evaluate(rows => deliver(rows), packets);
}

test.beforeEach(async ({page}) => {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:640,height:40});
  await page.addInitScript({content:`(() => {
    window.faults = [];
    addEventListener('error', e => faults.push(e.message));
    addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
    const handlers = new Map();
    window.deliver = packets => packets.forEach(([key, value]) => handlers.get(key)({}, value));
    const require = name => {
      if (name !== 'electron') throw Error('unexpected preload import');
      return {
        contextBridge:{exposeInMainWorld(key, value) {window[key] = value;}},
        ipcRenderer:{
          on(key, fn) { handlers.set(key, fn); },
          send(key) { faults.push('unexpected action: '+key); }
        }
      };
    };
    ${read('session-bar-preload.js')}
  })();`});
  await page.goto(new URL('session-bar.html',base).href);
});
test.afterEach(async ({page}) => {expect(await page.evaluate(() => faults)).toEqual([]);});

test('A status-only update preserves the independent window, keyboard focus and restore action', async ({page}) => {
  await notify(page,'connecting',{detached:true,maximized:true});
  await page.keyboard.press('Tab');
  const dock = page.locator('#dock');
  await expect(dock).toBeFocused();
  await notify(page,'failed');
  await expect(dock).toBeFocused();
  await expect(page.locator('#max')).toHaveAccessibleName('还原');
  await expect(page.locator('#back')).toHaveText('断开');
  await expect(page.locator('#title')).toHaveText('示例窗口failed');
  await expect(page.getByRole('status')).toHaveAccessibleName('连接失败');
  await page.keyboard.press('Tab');
  await expect(page.locator('#full')).toBeFocused();
});

test('A lost status cannot uncheck fullscreen or restore the disabled maximize action',async ({page}) => {
  await notify(page,'connecting',{detached:true,fullScreen:true});
  await notify(page,'lost');
  await expect(page.locator('#full')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#full')).toHaveText('退出全屏');
  await expect(page.locator('#max')).toBeDisabled();
  await expect(page.getByRole('status')).toHaveAccessibleName('连接已断开');
  await notify(page,'connecting',{detached:true,fullScreen:false});
  await expect(page.locator('#full')).toHaveAttribute('aria-pressed','false');
  await expect(page.locator('#max')).toBeEnabled();
});

test('Only a complete window update changes chrome; explicit docking still resets the bar', async ({page}) => {
  await notify(page,'connecting');
  await expect(page.locator('#dock')).toBeHidden();
  await page.evaluate(() => deliver([['qf-sessionbar-state',{detached:'false',state:'failed'}]]));
  await expect(page.locator('#dock')).toBeHidden();
  await notify(page,'connecting',{detached:true,maximized:true});
  await page.evaluate(() => deliver([['qf-sessionbar-state',{fullScreen:true,state:'lost'}]]));
  await expect(page.locator('#dock')).toBeVisible();
  await expect(page.locator('#max')).toHaveAccessibleName('还原');
  await notify(page,'lost',{detached:false});
  await notify(page,'failed');
  await expect(page.locator('#dock')).toBeHidden();
  await expect(page.locator('#back')).toHaveText('断开并返回');
  await expect(page.getByRole('status')).toHaveAccessibleName('连接失败');
});

for (const theme of ['light','dark']) {
  test('The status and controls remain readable in a 40px title bar / '+theme,async ({page}) => {
    await page.evaluate(t => deliver([['qf-theme-state',t]]), theme);
    await notify(page,'lost',{detached:true,fullScreen:true});
    for (const width of [320,420,490,640,900]) {
      await page.setViewportSize({width,height:40});
      const marker = page.getByRole('status',{name:'连接已断开'});
      await expect(marker).toBeInViewport({ratio:1});
      expect(await marker.evaluate(e=>getComputedStyle(e,'::after').content)).toContain('连接已断开');
      const issues = await page.evaluate(() => {
        const controls = document.querySelectorAll('#dot,#dock,#full,#min,#max,#back');
        return [...controls].filter(el => {
          const r = el.getBoundingClientRect();
          return !r.width || r.top<0 || r.bottom>innerHeight || r.left<0 || r.right>innerWidth ||
            el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1;
        }).map(el=>el.id);
      });
      expect(issues, width+'px').toEqual([]);
    }
  });
}
