// Only local shell code: native window events and the preload's IPC transport are inert.
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';

const base = new URL('../../../windows/', import.meta.url);
const source = name => readFileSync(new URL(name, base), 'utf8');
const main = source('main.js');
const start = main.indexOf('const chromeOwner = toolbarView;');
const end = main.indexOf('toolbarView.webContents.loadFile(', start);

async function fixture(page, theme = 'light') {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:900, height:52});
  await page.addInitScript({content:`(() => {
    window.commands = [];
    window.faults = [];
    addEventListener('error', e => faults.push(e.message));
    addEventListener('unhandledrejection', e => faults.push(String(e.reason)));
    const handlers = new Map();
    window.deliver = packets => packets.forEach(([key, value]) => handlers.get(key)?.({}, value));
    const require = name => {
      if (name !== 'electron') throw Error('unexpected preload import');
      return {
        contextBridge:{exposeInMainWorld(key, value) {window[key] = value;}},
        ipcRenderer:{
          on(key, fn) { handlers.set(key, fn); },
          send(key, value) { commands.push([key, value]); },
          invoke(key) {
            if (key === 'qf-ui-state') return new Promise(r => {window.seed = r;});
            if (key === 'qf-version') return Promise.resolve('3.0.0');
            if (['qf-autolaunch-get','qf-probe-get','qf-update-get'].includes(key)) return Promise.resolve(null);
            throw Error('unexpected read: '+key);
          }
        }
      };
    };
    ${source('toolbar-preload.js')}
  })();`});
  await page.goto(new URL('toolbar.html?t='+theme, base).href);

  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const win = new EventEmitter(), wc = new EventEmitter(), packets = [];
  win.isDestroyed = () => false;
  win.isMaximized = () => win.maximized;
  wc.isDestroyed = () => false;
  wc.send = (key, value) => packets.push([key, value]);
  const shell = {win, toolbarView:{webContents:wc}, desktopToolbarReady:false,
    broadcastAdmin(){}, applyViewVisibility(){}, broadcastViewState(){}};
  // Execute only the toolbar lifecycle registration from createWindow, not the application.
  runInNewContext(main.slice(start, end), shell, {timeout:500});
  const emit = async (event, maximized) => {
    win.maximized = maximized;
    (event === 'did-finish-load' || event === 'render-process-gone' ? wc : win).emit(event);
    await page.evaluate(rows => deliver(rows), packets.splice(0));
  };
  return {shell, win, wc, emit, button:page.getByRole('button',{name:/最大化|还原窗口/})};
}

test.afterEach(async ({page}) => { expect(await page.evaluate(() => faults)).toEqual([]); });

for (const theme of ['light','dark']) {
  test('Main window: native maximize/restore feedback and no optimistic keyboard toggle / '+theme, async ({page}) => {
    const {emit,button} = await fixture(page,theme);
    await emit('did-finish-load',false);
    await expect(button).toHaveAccessibleName('最大化窗口');
    await expect(button).toBeInViewport({ratio:1});
    const before = await button.boundingBox();
    await button.focus();
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => commands)).toEqual([['qf-win','max']]);
    await expect(button).toHaveAccessibleName('最大化窗口');
    await emit('maximize',true);
    await expect(button).toHaveAccessibleName('还原窗口');
    await expect(button).toHaveAttribute('title','还原窗口');
    await expect(button.locator('.restore')).toBeVisible();
    await expect(button.locator('.maximize')).toBeHidden();
    await expect(button).toBeFocused();
    expect(await button.boundingBox()).toEqual(before);
    await emit('unmaximize',false);
    await expect(button).toHaveAccessibleName('最大化窗口');
    await expect(button.locator('.restore')).toBeHidden();
    await expect(button.locator('.maximize')).toBeVisible();
    await expect(button).toBeFocused();
    expect(await page.evaluate(() => commands)).toEqual([['qf-win','max']]);
  });
}

test('Main window: saved or restored maximization is read from the host, not event names or fullscreen', async ({page}) => {
  const {emit,button} = await fixture(page);
  await emit('did-finish-load',true);
  await expect(button).toHaveAccessibleName('还原窗口');
  await page.evaluate(() => { seed({zoomPercent:100,fullScreen:false}); deliver([['qf-fs-state',true]]); });
  await expect(button).toHaveAccessibleName('还原窗口');
  await emit('maximize',false);
  await expect(button).toHaveAccessibleName('最大化窗口');
  await emit('restore',true);
  await expect(button).toHaveAccessibleName('还原窗口');
  await emit('leave-full-screen',false);
  await expect(button).toHaveAccessibleName('最大化窗口');
  await emit('enter-full-screen','false');
  await expect(button).toHaveAccessibleName('最大化 / 还原');
  expect(await page.evaluate(() => commands)).toEqual([]);
});

test('Main window: no updates from a retired toolbar or an unavailable renderer; reload reads current state',async ({page}) => {
  const {shell,emit,button,wc} = await fixture(page);
  await emit('did-finish-load',false);
  await emit('render-process-gone',false);
  await emit('maximize',true);
  await expect(button).toHaveAccessibleName('最大化窗口');
  await emit('did-finish-load',true);
  await expect(button).toHaveAccessibleName('还原窗口');
  wc.isDestroyed = () => true;
  await emit('unmaximize',false);
  await expect(button).toHaveAccessibleName('还原窗口');
  wc.isDestroyed = () => false;
  shell.toolbarView = null;
  await emit('unmaximize',false);
  await expect(button).toHaveAccessibleName('还原窗口');
  expect(await page.evaluate(() => commands)).toEqual([]);
});
