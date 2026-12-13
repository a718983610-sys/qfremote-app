// Packaged renderer pages, inert bridge / clipboard sink. No host, account or remote device.
import { test, expect } from '@playwright/test';
import license from '../../../windows/license.js';

const base = new URL('../../../windows/', import.meta.url);
test.beforeEach(async ({page}) => {
  await page.route('**/*',r=>r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws=>ws.close());
  await page.setViewportSize({width:320,height:380});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.clock.install({time:new Date('2026-12-14T00:00:00Z')});
});

const snapshot = code => ({username:'示例', decision:{code}, copy:license.gateCopyFor({code})});
async function gate(page) {
  await page.addInitScript(()=>{
    window.checks = [];
    window.qfGate = {
      onState(fn){window.pushStateToGate=fn;},
      getState:()=>new Promise(resolve=>{window.initial=resolve;}),
      recheck:()=>new Promise(resolve=>window.checks.push(resolve))
    };
  });
  await page.goto(new URL('license-gate.html',base).href);
}

test('Windows gate: a new decision takes precedence over a delayed initial snapshot',async({page})=>{
  await gate(page);
  await page.evaluate(([current,previous])=>{window.pushStateToGate(current);window.initial(previous);},
    [snapshot('DEVICE_REVIEW'),snapshot('G1')]);
  await expect(page.locator('#title')).toHaveText('设备异常登录');
  await expect(page.locator('#claimBox')).toBeHidden();
  await expect(page.locator('#primaryBtn')).toBeHidden();
});

test('Windows gate: refreshing the same state cannot steal keyboard focus in a short window',async({page})=>{
  await gate(page);
  await page.evaluate(s=>window.initial(s),snapshot('G1'));
  await page.clock.runFor(120);
  await expect(page.locator('#claimInput')).toBeFocused();
  const help=page.locator('#supportBtn');
  await help.focus();
  await page.evaluate(s=>window.pushStateToGate(s),snapshot('G1'));
  await page.clock.runFor(120);
  await expect(help).toBeFocused();
  await expect(help).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Windows gate: recheck provides single-flight keyboard feedback and never treats malformed IPC as confirmation',async({page})=>{
  await gate(page);
  await page.evaluate(s=>window.initial(s),snapshot('G3'));
  const check=page.locator('#recheckBtn');
  await check.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>window.checks.length)).toBe(1);
  await expect(check).toHaveAttribute('aria-busy','true');
  await page.evaluate(()=>window.checks.shift()({ok:'true'}));
  await expect(page.getByRole('alert')).toContainText('许可信息读取失败');
  await expect(check).toBeFocused();
  await expect(check).toBeEnabled();
  await check.click();
  await page.evaluate(()=>window.checks.shift()({ok:false,error:'网络暂不可用'}));
  await expect(page.getByRole('alert')).toHaveText('网络暂不可用');
  await check.click();
  await page.evaluate(s=>{window.pushStateToGate(s);window.checks.shift()({ok:true});},snapshot('G3'));
  await expect(page.locator('#err')).toBeEmpty();
  await expect(check).toHaveText('重新检查状态');
  await expect(check).toBeEnabled();
});

test('Windows gate: a late failed recheck cannot put an obsolete error on the replacement state',async({page})=>{
  await gate(page);
  await page.evaluate(s=>window.initial(s),snapshot('G1'));
  await page.locator('#recheckBtn').click();
  await page.evaluate(s=>{
    window.pushStateToGate(s);
    window.checks.shift()({ok:false,error:'已失效的提示'});
  },snapshot('DEVICE_REVIEW'));
  await expect(page.locator('#title')).toHaveText('设备异常登录');
  await expect(page.locator('#err')).toBeEmpty();
  await expect(page.locator('#recheckBtn')).toBeEnabled();
});

async function offline(page,target,streak,theme='light') {
  const url=new URL('offline.html',base);
  url.search = new URLSearchParams({u:target,d:'30',try:streak,t:theme}).toString();
  await page.goto(url.href);
}
test('Windows offline: theme redraws do not count as retries; only the host console supplies a streak',async({page})=>{
  const home='https://app.qfremote.top/';
  await offline(page,home,'3');
  await expect(page.locator('#attempts')).toHaveText('3 次');
  await offline(page,home,'3','dark');
  await expect(page.locator('#attempts')).toHaveText('3 次');
  await offline(page,home,'1');
  await expect(page.locator('#attempts')).toHaveText('1 次');
  for(const count of ['0','5x','3.2','-1','9007199254740993','']){
    await offline(page,home,count);
    await expect(page.locator('#attempts')).toHaveText('—');
  }
  await offline(page,'https://app.qfremote.top/console-engine/?view=fixture','1');
  await expect(page.locator('#attempts')).toHaveText('—');
});
test('Windows offline: copied log matches visible event, omits route/query and does not modify retry destination',async({page})=>{
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.log=text;}}});
  });
  const destination='https://app.qfremote.top/console-engine/?view=fixture#section';
  await offline(page,destination,'1');
  const at = await page.locator('#atTime').textContent();
  await page.clock.runFor(3000);
  await page.locator('#copyBtn').click();
  await expect(page.locator('#copyBtn')).toHaveText('已复制');
  const log=await page.evaluate(()=>window.log);
  expect(log).toContain('时间：'+at);
  expect(log).toContain('目标：app.qfremote.top');
  expect(log).not.toMatch(/console-engine|fixture|section/);
  expect(log).toContain('连续失败：—');
  await expect(page.locator('#retry')).toHaveAttribute('href',destination);
});
