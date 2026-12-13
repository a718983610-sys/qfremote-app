// Use the packaged About page with inert read-only IPC doubles. No Electron, device or service.
import { test, expect } from '@playwright/test';

const base = new URL('../../../windows/', import.meta.url);
const good = {state:'ok', ok:true, at:'2026-12-13T09:30:21.123Z', ms:0, detail:'服务器响应正常（HTTP 200）'};
const zero = {points:0, displayText:'使用该软件已经0天'};

async function about(page, {width=320, theme='dark', points=true}={}) {
  await page.setViewportSize({width,height:390});
  await page.route('**/*', r => r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws => ws.close());
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.clock.install();
  await page.addInitScript(enabled => {
    window.reads = {check:[], stats:[]};
    window.faults = [];
    window.addEventListener('error', e => window.faults.push(e.message));
    window.addEventListener('unhandledrejection', e => window.faults.push(String(e.reason)));
    const pending = name => new Promise((resolve,reject) => reads[name].push({resolve,reject}));
    window.qfAbout = {
      onTheme(){}, getAutoLaunch:async()=>false, onUpdateState(){}, getUpdateState:async()=>({phase:'idle'}),
      onUpdateProgress(){}, getUpdateSettings:async()=>({installMode:'installed',settings:{enabled:true,askBeforeDownload:false}}),
      check:()=>pending('check'), getPoints:enabled?()=>pending('stats'):undefined
    };
  },points);
  await page.goto(new URL('about.html?v=3.0.0&d=2026-12-13&u=https://example.invalid/&t='+theme,base).href);
}
const answer = (page,name,value,index=-1) => page.evaluate(
  ([name,value,index])=>reads[name].at(index).resolve(value), [name,value,index]);
const count = (page,name) => page.evaluate(name=>reads[name].length,name);
const check = page => page.getByRole('button',{name:'检查服务器状态'});
const refresh = page => page.getByRole('button',{name:'刷新使用时长与积分'});
test.afterEach(async({page})=>{ expect(await page.evaluate(()=>window.faults)).toEqual([]); });

test('About: a concurrent checking snapshot is neither the previous success nor the previous failure', async({page})=>{
  await about(page);
  for (const ok of [true,false,null]) {
    await check(page).click();
    await answer(page,'check',{...good,state:'checking',ok,ms:null,detail:'检测中…'});
    await expect(page.locator('#res')).toContainText('正在进行');
    await expect(page.locator('#res .ok, #res .bad')).toHaveCount(0);
  }
});
test('About: only final consistent receipts render; invalid, rejected and HTTP failures stay distinct', async({page})=>{
  await about(page);
  for (const reply of [null,{}, {...good,ok:'false'}, {...good,state:'bad'}, {...good,state:'unknown'},
    {...good,detail:'服务器异常（HTTP 503）'}, {...good,stale:true}, {...good,at:'yesterday'}, {...good,ms:-1}, {...good,ms:null}]) {
    await check(page).click();
    await answer(page,'check',reply);
    await expect(page.locator('#res')).toHaveText('未取得有效检测结果，请重试。');
  }
  await check(page).click();
  await page.evaluate(()=>reads.check.at(-1).reject(Error('raw computer data')));
  await expect(page.locator('#res')).toHaveText('未取得有效检测结果，请重试。');
  await check(page).click();
  await answer(page,'check',{...good,state:'bad',ok:false,detail:'服务器异常（HTTP 503）'});
  await expect(page.locator('#res .bad')).toHaveText('服务器检测未通过');
  await expect(page.locator('#res')).toContainText('HTTP 503');
  await check(page).click();
  await answer(page,'check',{...good,state:'bad',ok:false,detail:'无法连接：private/local'});
  await expect(page.locator('#res .bad')).toHaveCount(1);
  await expect(page.locator('#res')).not.toContainText('private');
  await check(page).click();
  await answer(page,'check',good);
  await expect(page.locator('#res .ok')).toHaveText('服务器可达');
  await expect(page.locator('#res')).toContainText('用时 0 毫秒');
});
test('About: keyboard focus survives a single-flight probe, timeout, retry and late completion',async({page})=>{
  await about(page);
  await check(page).focus();
  await page.keyboard.press('Enter');
  await expect(check(page)).toBeFocused();
  await expect(check(page)).toBeDisabled();
  await page.keyboard.press('Space');
  expect(await count(page,'check')).toBe(1);
  await page.clock.fastForward(15001);
  await expect(page.locator('#res')).toContainText('超时');
  await expect(check(page)).toBeEnabled();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await answer(page,'check',good);
  await answer(page,'check',{...good,state:'bad',ok:false},0);
  await expect(page.locator('#res .ok')).toHaveText('服务器可达');
  await expect(check(page)).not.toBeFocused();
  expect(await count(page,'check')).toBe(2);
});
test('About: missing or partial stats, zero and a valid fallback are distinguishable',async({page})=>{
  await about(page);
  await answer(page,'stats',{points:'2000',displayText:'使用该软件已经1年02天'});
  await expect(page.locator('#rPoints')).toHaveText('—');
  await expect(page.locator('#rDuration')).toHaveText('使用该软件已经1年02天');
  await expect(page.locator('#statsStatus')).toContainText('积分暂不可用');
  for (const reply of [null,{points:-1,displayText:' '},{points:1.5,displayText:'unknown'},
    {...zero,ok:false},{...zero,persisted:false},{...zero,forceLogout:true},{...zero,stale:true}]) {
    await refresh(page).click();
    await answer(page,'stats',reply);
    await expect(page.locator('#rPoints')).toHaveText('—');
    await expect(page.locator('#rDuration')).toHaveText('—');
    await expect(page.locator('#statsStatus')).toContainText('时长和积分暂不可用');
  }
  await refresh(page).click();
  await answer(page,'stats',{points:18,displayText:'raw internal issue'});
  await expect(page.locator('#rPoints')).toHaveText('18 分');
  await expect(page.locator('#rDuration')).toHaveText('—');
  await expect(page.locator('#statsStatus')).toContainText('时长暂不可用');
  for (const displayText of ['使用该软件已经0天','0 天','2 年 07 天']) {
    await refresh(page).click();
    await expect(page.locator('#rPoints')).toHaveText('—');
    await answer(page,'stats',{points:0,displayText});
    await expect(page.locator('#rPoints')).toHaveText('0 分');
    await expect(page.locator('#rDuration')).toHaveText(displayText);
    await expect(page.locator('#statsStatus')).toContainText('已更新');
  }
});
test('About: stalled stats never block server checks or overwrite a manual retry',async({page})=>{
  await about(page);
  await expect(page.locator('#statsStatus')).toContainText('正在读取');
  await check(page).click();
  await answer(page,'check',good);
  await expect(page.locator('#res .ok')).toBeVisible();
  await page.clock.fastForward(15001);
  await expect(page.locator('#statsStatus')).toContainText('超时');
  await refresh(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(refresh(page)).toBeFocused();
  expect(await count(page,'stats')).toBe(2);
  await answer(page,'stats',zero);
  await answer(page,'stats',{points:999,displayText:'1 天'},0);
  await expect(page.locator('#rPoints')).toHaveText('0 分');
  await refresh(page).click();
  await page.evaluate(()=>reads.stats.at(-1).reject(Error('raw error')));
  await expect(page.locator('#statsStatus')).toHaveText('时长和积分暂不可用，请重试。');
  await expect(page.locator('#rPoints')).toHaveText('—');
  await expect(page.locator('#res .ok')).toBeVisible();
});
test('About: absent read bridge does not offer a dead refresh action',async({page})=>{
  await about(page,{points:false});
  await expect(page.locator('#statsStatus')).toContainText('暂不支持');
  await expect(page.locator('#statsRefresh')).toBeHidden();
  expect(await count(page,'stats')).toBe(0);
});
for (const [width,theme] of [[280,'dark'],[320,'light'],[480,'dark']]) {
  test('About: '+width+'px '+theme+' status, keyboard order and wrapping',async({page})=>{
    await about(page,{width,theme});
    await answer(page,'stats',{points:123456789,displayText:'使用该软件已经10年230天'});
    await page.locator('#close').focus();
    await page.keyboard.press('Tab');
    await expect(refresh(page)).toBeFocused();
    await expect(refresh(page)).toHaveCSS('outline-style','solid');
    await page.keyboard.press('Tab');
    await expect(check(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await answer(page,'check',{...good,state:'bad',ok:false,detail:'服务器异常（HTTP 503）'});
    await expect(page.locator('#res')).toContainText('HTTP 503');
    const issues = await page.evaluate(()=>{
      const items = [...document.querySelectorAll('.head, .head > *, .head + .card, .stats-foot, #statsStatus, #statsRefresh, #check, #res, #rDuration, #rPoints')];
      return items.filter(x=>{
        const r=x.getBoundingClientRect();
        return r.left<0 || r.right>innerWidth+1 || x.scrollWidth>x.clientWidth+1 || x.scrollHeight>x.clientHeight+1;
      }).map(x=>x.id||x.className);
    });
    expect(issues).toEqual([]);
  });
}
