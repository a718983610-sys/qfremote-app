// Local toolbar and preload, with inert IPC. No native keyboard shortcuts or device connections.
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

const base = new URL('../../../windows/',import.meta.url);
const preload = readFileSync(new URL('toolbar-preload.js',base),'utf8');
async function openTools(page, pinned = false, width = 1500) {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.setViewportSize({width,height:44});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.clock.install();
  await page.addInitScript({content:`(() => {
    window.faults = [];
    addEventListener('error', e => faults.push(e.message));
    addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
    const handlers = new Map();
    const reads = {'qf-version':'3.0.0','qf-autolaunch-get':false,'qf-ui-state':{zoomPercent:100},
      'qf-probe-get':null,'qf-update-get':null};
    window.localView = () => handlers.get('qf-view-state')({},'session',
      {title:'本地示例',focus:false,inputHere:false});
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
  await page.evaluate(() => localView());
  const tools = page.locator('#desktopTools'), pin = page.locator('#desktopPinTools');
  const probe = page.locator('#probe'), detail = page.locator('#pdetail');
  await tools.focus();
  await page.keyboard.press('Enter');
  if (pinned) {
    await pin.focus();
    await page.keyboard.press('Space');
  }
  await page.clock.fastForward(50);
  await expect(tools).toHaveAttribute('aria-expanded','true');
  await expect(pin).toHaveAttribute('aria-pressed',String(pinned));
  await probe.focus();
  await page.keyboard.press('Enter');
  await expect(detail).toBeInViewport({ratio:1});
  await expect(probe).toHaveAttribute('aria-expanded','true');
  return {tools,pin,probe,detail};
}
test.afterEach(async ({page}) => {expect(await page.evaluate(() => faults)).toEqual([]);});

for (const pinned of [false,true]) {
  test('Escape dismisses the server detail before the toolbar / pinned='+pinned,async ({page}) => {
    const {tools,pin,probe,detail} = await openTools(page,pinned,pinned ? 900 : 1500);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(probe).toHaveAttribute('aria-expanded','false');
    await expect(tools).toHaveAttribute('aria-expanded','true');
    await expect(pin).toHaveAttribute('aria-pressed',String(pinned));
    await expect(probe).toBeFocused();
    await page.clock.fastForward(7000);
    await expect(probe).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tools).toHaveAttribute('aria-expanded','false');
    await expect(pin).toHaveAttribute('aria-pressed','false');
    await expect(tools).toBeFocused();
  });
}

test('Holding Escape does not dismiss both layers; a fresh press still works',async ({page}) => {
  const {tools,probe,detail} = await openTools(page,true);
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await expect(detail).toBeHidden();
  await expect(tools).toHaveAttribute('aria-expanded','true');
  await expect(probe).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(detail).toBeHidden();
  await expect(probe).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tools).toHaveAttribute('aria-expanded','false');
  await expect(tools).toBeFocused();
});

test('Expired detail needs no extra Escape',async ({page}) => {
  const {tools,probe,detail} = await openTools(page,true);
  await page.clock.fastForward(6100);
  await expect(detail).toBeHidden();
  await expect(probe).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tools).toHaveAttribute('aria-expanded','false');
  await expect(tools).toBeFocused();
});
