// Local Windows renderers only. No updater, OS settings, device, IPC or network calls.
import { test, expect } from '@playwright/test';

const base = new URL('../../../windows/', import.meta.url);
test.beforeEach(async ({page}) => {
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
});

async function updater(page) {
  await page.setViewportSize({width:320, height:380});
  await page.addInitScript(() => {
    window.sent = [];
    window.qfForce = {
      onState(fn) { window.state = fn; },
      onProgress(fn) { window.packet = fn; },
      getState: () => new Promise(resolve => { window.initial = resolve; }),
      download() { sent.push('download'); },
      openInstaller() { sent.push('open'); },
      release() { sent.push('release'); }
    };
  });
  await page.goto(new URL('force-update.html?t=dark&size=bad&notes='+'Long'.repeat(100),base).href);
}

test('forced update: delayed snapshot and late packets cannot replace a host error; retry clears release immediately', async ({page}) => {
  await updater(page);
  await page.evaluate(() => {
    state({phase:'failed',error:'校验失败'});
    initial({phase:'downloaded'});
    packet({received:50,total:100,percent:50});
  });
  await expect(page.getByRole('status')).toContainText('校验失败');
  const retry = page.getByRole('button',{name:'重新下载'});
  await retry.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.locator('#releaseBtn')).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('等待下载开始…');
  await page.evaluate(() => state({phase:'downloading'}));
  await page.clock.fastForward(62000);
  await expect(page.locator('#releaseBtn')).toBeHidden();
  await page.evaluate(() => initial({phase:'failed',error:'网络超时'}));
  await page.getByRole('button',{name:/先进入软件/}).click();
  expect(await page.evaluate(() => sent)).toEqual(['download','release']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('forced update: a delayed idle check cannot re-open release after a newer verified result', async ({page}) => {
  await updater(page);
  await page.evaluate(() => initial({phase:'downloading',percent:40}));
  await page.clock.fastForward(62000);
  await expect(page.getByRole('status')).toContainText('暂未收到新进度');
  await page.evaluate(() => {
    state({phase:'downloaded'});
    initial({phase:'failed',error:'延迟的错误'});
  });
  await expect(page.getByRole('status')).toContainText('完整性核对通过');
  await expect(page.locator('#releaseBtn')).toBeHidden();
  expect(await page.evaluate(() => sent)).toEqual([]);
});

test('forced update: unknown byte count stays indeterminate, and receiving 100% does not verify the package', async ({page}) => {
  await updater(page);
  await expect(page.getByRole('status')).not.toContainText('安装包');
  await page.getByRole('button',{name:'立即更新'}).click();
  await page.evaluate(() => {
    state({phase:'downloading',percent:0});
    packet({received:20,total:null,percent:null});
  });
  const bar = page.getByRole('progressbar',{name:'更新包下载进度'});
  await expect(bar).toBeVisible();
  expect(await bar.getAttribute('aria-valuenow')).toBeNull();
  await expect(page.locator('#fill')).toHaveCSS('animation-name','none');
  await page.evaluate(() => packet({received:31,total:100,percent:999}));
  await expect(page.getByRole('status')).toContainText('31 B');
  await page.evaluate(() => {
    packet({received:50,total:100,percent:50});
    packet({received:40,total:100,percent:40});
  });
  await expect(bar).toHaveAttribute('aria-valuenow','50');
  await page.evaluate(() => packet({received:100,total:100,percent:100}));
  await expect(page.getByRole('status')).toContainText('等待完整性核对结果');
  await expect(page.locator('#forceBtn')).toBeDisabled();
  await page.evaluate(() => state({phase:'failed',error:'大小不符'}));
  await expect(bar).toBeHidden();
  await expect(page.getByRole('status')).toContainText('大小不符');
  expect(await page.evaluate(() => sent)).toEqual(['download']);
});

test('forced update: keyboard activation is single-flight; launch failure retries the same verified file', async ({page}) => {
  await updater(page);
  await page.evaluate(() => initial({phase:'downloaded'}));
  const install = page.getByRole('button',{name:'安装更新并重启'});
  await install.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.locator('#forceBtn')).toBeDisabled();
  await page.evaluate(() => {
    state({phase:'downloaded', error:'安装程序未启动'});
    packet({received:96,total:100,percent:96});
  });
  await expect(page.getByRole('status')).toHaveText('安装程序未启动');
  await expect(page.locator('#releaseBtn')).toBeHidden();
  await install.click();
  await page.evaluate(() => state({phase:'installing'}));
  await expect(page.locator('#forceBtn')).toHaveText('正在安装…');
  expect(await page.evaluate(() => sent)).toEqual(['open','open']);
});

async function toolbar(page) {
  await page.setViewportSize({width:1600,height:52});
  await page.addInitScript(() => {
    window.events = {};
    window.qfNav = new Proxy({
      getVersion:async ()=>'3.0.0',getProbe:async ()=>null,getAutoLaunch:async ()=>false,
      getUiState:()=>new Promise(resolve=>{window.ui=resolve;}),
      getUpdateState:()=>new Promise(resolve=>{window.update=resolve;}),
      toggleTop(){events.onTopState(true);}
    }, {get(target,key) {
      if (key in target) return target[key];
      if (key.startsWith('on')) return fn=>{events[key]=fn;};
      throw Error('Unexpected action: '+key);
    }});
  });
  await page.goto(new URL('toolbar.html',base).href);
}

test('toolbar: delayed snapshot cannot undo live top, zoom, fullscreen, theme and update feedback',async ({page})=>{
  await toolbar(page);
  const pin = page.getByRole('button',{name:'窗口置顶'});
  await pin.click();
  await page.evaluate(()=>{
    events.onZoomState(125);
    events.onFsState(true);
    events.onThemeMode({mode:'dark',resolved:'dark'});
    events.onUpdateState({phase:'downloaded',manifest:{version:'3.1.0'}});
    ui({zoomPercent:100,fullScreen:false,alwaysOnTop:false,themeMode:'system',themeResolved:'light'});
    update({phase:'idle'});
  });
  await expect(pin).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#zpct')).toHaveText('125%');
  await expect(page.locator('#fs')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.locator('#themeBtn')).toHaveAccessibleName(/主题：深色/);
  await expect(page.locator('#updBadge')).toHaveAccessibleName(/已下载 v3.1.0/);
  await page.evaluate(()=>events.onTopState(false));
  await expect(pin).toHaveAttribute('aria-pressed','false');
});

test('toolbar: each field seeds independently, compact badge retains the failure reason action',async ({page})=>{
  await toolbar(page);
  await page.setViewportSize({width:1020,height:52});
  await page.evaluate(()=>{
    events.onZoomState(90);
    ui({zoomPercent:110,fullScreen:true,alwaysOnTop:true,themeMode:'system',themeResolved:'dark'});
    update({phase:'download-failed',manifest:{version:'3.1.1'}});
  });
  await expect(page.locator('#zpct')).toHaveText('90%');
  await expect(page.locator('#pin')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#fs')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect(page.locator('#updBadgeTx')).toBeHidden();
  await expect(page.locator('#updBadge')).toHaveAccessibleName(/下载失败 v3.1.1，查看原因并重试/);
  await expect(page.locator('.winbtn.close')).toBeInViewport({ratio:1});
});
