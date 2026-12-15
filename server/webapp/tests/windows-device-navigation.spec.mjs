// Packaged Windows renderer and its real stylesheet. The bridge is local and inert.
// No Electron host, login, network connection or remote command is involved.
import { test, expect } from '@playwright/test';

const base = new URL('../../../windows/', import.meta.url);
const pc = (id, status='online') => ({id, status, name:'工作站', host:'示例主机', online:status==='online'});
const groups = [
  {name:'一组', devices:[pc('a'), pc('b', 'connecting')]},
  {name:'二组', devices:[pc('c','offline'), ...Array.from({length:24}, (_,i)=>pc('pc-'+i))]}
];
const reply = data => {
  const rows = data.flatMap(g=>g.devices);
  return { ok:true, model:{ groups:data, total:rows.length, onlineCount:rows.filter(d=>d.online).length } };
};
const row = (page,id)=>page.locator('[data-node-id="'+id+'"]');

async function devices(page,{width=360,height=350,theme='light',data=groups,wait=false}={}) {
  await page.setViewportSize({width,height});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.route('**/*', r=>r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws=>ws.close());
  await page.addInitScript(initial=>{
    window.faults=[]; window.calls=0; window.opened=0; window.pending=[];
    addEventListener('error',e=>faults.push(e.message));
    addEventListener('unhandledrejection',e=>faults.push(String(e.reason)));
    window.qfDevices={
      onTheme(){}, onClear(cb){window.clearList=cb;}, onReset(cb){window.resetList=cb;},
      onConnectState(){},
      open(){opened++;},
      list(){
        calls++;
        return calls===1 && initial ? Promise.resolve(initial) : new Promise(resolve=>pending.push(resolve));
      }
    };
  }, wait ? null : reply(data));
  await page.goto(new URL('devices.html?t='+theme,base).href);
}
test.afterEach(async({page})=>{
  expect(await page.evaluate(()=>({faults,opened}))).toEqual({faults:[],opened:0});
});

test('Same-name rows announce their group; arrows cross groups without changing selection',async({page})=>{
  await devices(page);
  await page.locator('#refreshBtn').focus();
  await page.keyboard.press('Tab');
  await expect(row(page,'a')).toBeFocused();
  await expect(row(page,'a')).toHaveAccessibleDescription('一组');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(row(page,'c')).toBeFocused();
  await expect(row(page,'c')).toHaveAccessibleDescription('二组');
  await expect(row(page,'a')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.row[tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('End');
  await expect(row(page,'pc-23')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect(row(page,'a')).toBeFocused();
  await expect(page.locator('#metrics .mono')).toHaveText('a');
});

test('Tab goes directly to the selected device, Escape returns to its row, not another device',async({page})=>{
  await devices(page);
  await row(page,'a').focus();
  await page.keyboard.press('Enter');
  await expect(row(page,'a')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('region',{name:'工作站'})).toBeFocused();
  await expect(page.locator('#detail')).toHaveAccessibleDescription(/一组.*在线/);
  await page.keyboard.press('Tab');
  await expect(page.locator('#actConnect')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row(page,'a')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.locator('#detail')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row(page,'b')).toBeFocused();
});

test('Connecting does not read as offline; either state leaves actions unavailable',async({page})=>{
  await devices(page);
  for(const id of ['b','c','a']){
    await row(page,id).click();
    await expect(page.locator('#metrics .mono')).toHaveText(id);
    if(id==='a') await expect(page.locator('#offNote')).toBeHidden();
    else {
      await expect(page.locator('.actions button:disabled')).toHaveCount(3);
      await expect(page.locator('#offNote')).toContainText(id==='b' ? '连接中' : '不在线');
      if(id==='b') await expect(page.locator('#offNote')).not.toContainText('不在线');
    }
  }
});

test('Changing devices in a short split view starts details at the new heading',async({page})=>{
  await devices(page,{width:940,height:280,theme:'dark'});
  await row(page,'a').click();
  const panel=page.locator('#detail');
  await panel.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  expect(await panel.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await row(page,'b').click();
  expect(await panel.evaluate(el=>el.scrollTop)).toBe(0);
  await expect(page.locator('#dName')).toBeInViewport({ratio:1});
});

for (const theme of ['dark','light']) {
  test('Long list keeps its focus ring and returns from details across the split breakpoint / '+theme,async({page})=>{
    await devices(page,{theme});
    for(const [width,height] of [[320,210],[760,280],[761,280],[1080,480]]){
      await page.setViewportSize({width,height});
      await row(page,'a').focus();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await expect(page.locator('#detail')).toHaveAccessibleDescription(/二组.*在线/);
      await expect(page.locator('#dName')).toBeInViewport({ratio:1});
      await page.keyboard.press('Escape');
      await expect(row(page,'pc-23')).toBeFocused();
      const fits = await page.evaluate(()=>{
        const el=document.activeElement, r=el.getBoundingClientRect(), css=getComputedStyle(el);
        const ring=parseFloat(css.outlineWidth)+parseFloat(css.outlineOffset);
        const list=document.querySelector('.list'), box=list.getBoundingClientRect();
        const clipped=getComputedStyle(list).overflowY==='auto';
        return ring>0 && r.top-ring>=Math.max(0,clipped?box.top:0)
          && r.bottom+ring<=Math.min(innerHeight,clipped?box.bottom:innerHeight)
          && r.left>=ring && r.right+ring<=innerWidth && document.documentElement.scrollWidth<=innerWidth;
      });
      expect(fits, width+'px').toBe(true);
    }
  });
}

test('A stalled list stops after the probe budget; manual retry wins over the late result',async({page})=>{
  await page.clock.install();
  await devices(page,{wait:true});
  await page.clock.fastForward(16500);
  await expect(page.locator('#skel')).toBeVisible();
  await page.clock.fastForward(4000);
  await expect(page.locator('#stateTitle')).toContainText('超时');
  await expect(page.locator('#skel')).toBeHidden();
  expect(await page.evaluate(()=>calls)).toBe(1);
  await page.locator('#retryBtn').click();
  await page.evaluate(([latest,late])=>{pending.pop()(latest);pending.shift()(late);},
    [reply([{name:'新组',devices:[pc('new')]}]),reply(groups)]);
  await expect(row(page,'new')).toBeVisible();
  await expect(page.locator('.row')).toHaveCount(1);
  expect(await page.evaluate(()=>calls)).toBe(2);
});

test('Clear during a stalled read suppresses both expiry and late results',async({page})=>{
  await page.clock.install();
  await devices(page,{wait:true});
  await page.evaluate(()=>clearList());
  await page.clock.fastForward(22000);
  await page.evaluate(value=>pending.shift()(value),reply(groups));
  await expect(page.locator('#stateBox')).toBeHidden();
  await expect(page.locator('#skel')).toBeHidden();
  await expect(page.locator('.row')).toHaveCount(0);
  expect(await page.evaluate(()=>calls)).toBe(1);
});

test('A newer list keeps its selected tab stop when the superseded read expires',async({page})=>{
  await page.clock.install();
  await devices(page);
  await row(page,'c').click();
  await page.locator('#refreshBtn').click();
  await page.clock.fastForward(4000);
  await page.locator('#refreshBtn').click();
  await page.evaluate(value=>pending.pop()(value),reply(groups.slice().reverse()));
  await page.clock.fastForward(18000);
  await expect(page.locator('#stateBox')).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(row(page,'c')).toBeFocused();
  await expect(row(page,'c')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#metrics .mono')).toHaveText('c');
  expect(await page.evaluate(()=>calls)).toBe(3);
});
