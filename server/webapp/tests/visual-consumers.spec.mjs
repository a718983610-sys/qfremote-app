// Run actual entry points. All network and desktop IPC ends in these fixtures.
// Nothing below signs in, orders, redeems, sends a message or connects to a host.
import { test, expect } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = 'https://visual.invalid';
const web = fileURLToPath(new URL('../', import.meta.url));
const win = fileURLToPath(new URL('../../../windows/', import.meta.url));
const palettes = JSON.parse(readFileSync(new URL('../../ext/theme-palettes.generated.json', import.meta.url)));
const rgb = hex => 'rgb(' + hex.slice(1).match(/../g).map(x=>parseInt(x,16)).join(', ') + ')';
const golden = ['pro-black-gold','pro-gold-night'];
function theme(id) {
  const pro = golden.includes(id);
  return {id, name:id, colors:palettes[id], iconStyle:pro?'gold':'line', tier:pro?'pro':'normal', mode:pro?'dark':'light'};
}

async function offline(page, base, api, disableScripts=false) {
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*', socket=>socket.close());
  await page.route('**/*', route=>{
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = path.resolve(base, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (file.startsWith(base) && statSync(file,{throwIfNoEntry:false})?.isFile()) {
      const headers = disableScripts ? {'Content-Security-Policy':"script-src 'none'"} : {};
      return route.fulfill({path:file, headers});
    }
    const result = api?.(url.pathname);
    return route.fulfill(result ? {json:result} : {status:404,json:{ok:false}});
  });
  return errors;
}

async function app(page,id='classic') {
  const s={id,orders:0,welfare:0};
  s.errors = await offline(page,web,p=>{
    const pro = golden.includes(s.id);
    switch (p) {
      case '/license/api/me': return {ok:true,username:'sample',hasKey:true,webEnabled:true,webBy:'paid',decision:{allow:true,code:'OK'},entitlement:{proActive:pro}};
      case '/home/api/stats': return {ok:true,displayName:'Sample',isAdmin:false,devices:[]};
      case '/theme/api/list': return {ok:true,proActive:pro,selected:s.id,theme:theme(s.id),themes:['classic',...golden].map(theme)};
      case '/license/api/pay/orders': return ++s.orders === 1 ? {ok:false,msg:'读取失败'} : {ok:true,orders:[]};
      case '/points/api/me': return {ok:true,points:0,totalSeconds:0,earn:{balance:0,todayGranted:0,todayCap:10},displayText:'<仅示例>'};
      case '/license/api/mykeys': return {ok:true,keys:[]};
      case '/points/api/welfare': return ++s.welfare === 1 ? {ok:false} : {ok:true,offers:[
        {plan:'zero',planName:'零分示例',cost:0},{plan:'unknown',planName:'未知示例',cost:null}
      ],records:[]};
      case '/chat/api/friends': return {ok:true,peers:[]};
    }
  });
  await page.goto(origin+'/#home');
  await expect(page.locator('#shellRoot')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme',id);
  return s;
}
const move = (page,name) => page.evaluate(name=>{location.hash='#'+name;},name);
const brightness = (page,mode) => page.evaluate(mode=>window.dispatchEvent(
  new CustomEvent('qf-theme-state',{detail:{mode,resolved:mode}})),mode);
const css = (locator,prop) => locator.evaluate((el,p)=>getComputedStyle(el)[p],prop);

for (const id of golden) test('Web '+id+' selects chrome, preserves control ink, and clears on downgrade',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  const state = await app(page,id);
  const gold = rgb(palettes[id].accent);
  const nav = page.locator('#sidebar .nav.on');
  const icon = nav.locator('svg.ic');
  await expect(nav).toHaveCSS('box-shadow', new RegExp(gold.replace(/[()]/g,'\\$&')));
  await expect(icon).toHaveCSS('color',gold);
  await expect(icon).toHaveCSS('filter','none');
  await expect(page.locator('#sidebar')).toHaveCSS('background-color',rgb(palettes[id].bg));
  const logout = page.locator('#sidebar [data-nav=logout] .logout-icon');
  await expect(logout.locator('svg.ic')).toHaveCSS('color',await css(logout,'color'));
  expect(await css(logout,'color')).not.toBe(gold);
  await page.evaluate(()=>{
    document.querySelector('#view').insertAdjacentHTML('beforeend',QFComponents.render('button',{
      label:'查看',icon:'monitor',attrs:{'data-probe':'icon',type:'button'}
    }));
  });
  const button=page.locator('[data-probe=icon]');
  await expect(button).toHaveCSS('background-color',gold);
  await expect(button.locator('svg.ic')).toHaveCSS('color','rgb(0, 0, 0)');
  await brightness(page,'light');
  await expect(icon).not.toHaveCSS('color',gold);
  await expect(button).not.toHaveCSS('background-color',gold);
  await brightness(page,'dark');
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('#bnav')).toHaveCSS('background-color',rgb(palettes[id].surface));
  expect(await css(page.locator('#bnav button.on'),'boxShadow')).toContain(gold);
  await move(page,'profile');
  const swatch=page.locator('.qf-theme-card.on .qf-theme-sw');
  await expect(swatch).toHaveAttribute('aria-hidden','true');
  expect(await swatch.evaluate(el=>getComputedStyle(el,'::after').backgroundColor)).toBe(gold);
  state.id='classic';
  await page.evaluate(()=>checkSession(true,{force:true}));
  await expect(page.locator('html')).toHaveAttribute('data-pro-icon','standard');
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
  expect(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--qf-selection-edge'))).toBe('');
  expect(state.errors).toEqual([]);
});

test('Web compact desktop puts the entire sign-out action above the scroll edge',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  const state=await app(page);
  for (const height of [800,768,720]) {
    await page.setViewportSize({width:1280,height});
    const list=page.locator('#sidebar .sidenav');
    // A partially rendered button also counts as visible to Playwright.
    await expect.poll(()=>list.evaluate(el=>{
      const item=el.querySelector('[data-nav=logout]').getBoundingClientRect();
      return item.bottom<=el.getBoundingClientRect().bottom+1 && item.height>=36 && !el.scrollTop;
    })).toBe(true);
  }
  expect(state.errors).toEqual([]);
});

test('Web routes consume the registry and retry failures without replacing zero or unknown values',async({page})=>{
  await page.setViewportSize({width:320,height:700});
  const state = await app(page);
  await expect(page.locator('#homeDev .ev-list .row')).toHaveCount(3);
  await page.evaluate(()=>{
    const render = QFComponents.render;
    window.usedComponents=[];
    QFComponents.render=(name,props)=>{window.usedComponents.push(name);return render(name,props);};
  });
  await move(page,'orders');
  const retry=page.locator('#ordList [data-retry]');
  await expect(retry).toHaveAttribute('type','button');
  await retry.click();
  await expect(page.locator('#ordList [data-go=purchase]')).toBeVisible();
  expect(state.orders).toBe(2);
  await move(page,'points');
  await expect(page.locator('#pt-balance')).toHaveText('0');
  await expect(page.locator('#ptsBody .stat b')).toHaveText(['0','0.0','0 / 10']);
  await expect(page.locator('#ptsBody')).toContainText('<仅示例>');
  await page.locator('#ptsBody [data-pts-retry]').first().click();
  await expect(page.locator('[data-redeem=zero]')).toHaveAttribute('data-cost','0');
  await expect(page.locator('[data-redeem=unknown]')).toBeDisabled();
  expect(state.welfare).toBe(2);
  expect(await page.evaluate(()=>window.usedComponents)).toEqual(expect.arrayContaining(['empty-state','button','stat-card']));
  expect(await page.locator('#ptsBody').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  expect(state.errors).toEqual([]);
});

test('Web chat viewport never collapses in landscape and wraps long receipts at 320px',async({page})=>{
  await page.setViewportSize({width:640,height:320});
  const state = await app(page);
  await move(page,'chat');
  await page.locator('.chatwrap').evaluate(el=>el.classList.add('showthread'));
  const box=page.locator('#chMsgs');
  await box.evaluate(el=>{
    el.innerHTML='<div class="cht-msg me"><div class="cht-bub">收到</div><div class="cht-meta"><span>2026-12-13 21:59:18</span><span>对方已读</span><span>撤回消息</span></div></div>';
  });
  for (const viewport of [{width:640,height:320},{width:320,height:640}]) {
    await page.setViewportSize(viewport);
    await box.scrollIntoViewIfNeeded();
    expect((await box.boundingBox()).height).toBeGreaterThanOrEqual(144);
    await expect(box.locator('.cht-meta')).toHaveCSS('flex-wrap','wrap');
    expect(await box.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
    expect((await page.locator('#chSend').boundingBox()).height).toBeGreaterThanOrEqual(44);
    for (const [id, edge] of [['chInput','start'], ['chSend','end']]) {
      await page.locator('#'+id).evaluate((el,block)=>el.scrollIntoView({block,behavior:'instant'}),edge);
      const r=await page.locator('#'+id).boundingBox();
      const top=await page.locator('.top').boundingBox();
      const bar=await page.locator('#bnav').boundingBox();
      expect(r.y).toBeGreaterThanOrEqual(top.y+top.height-1);
      expect(r.y+r.height).toBeLessThanOrEqual(bar.y+1);
    }
  }
  expect(state.errors).toEqual([]);
});

test('Windows device view consumes the matched IPC accent, not on offline or mismatched state',async({page})=>{
  const errors=await offline(page,win);
  await page.addInitScript(()=>{
    window.qfDevices={
      onTheme:cb=>{window.setPalette=cb;}, onClear:cb=>{window.clearModel=cb;}, onReset:()=>{},
      onConnectState:()=>{},
      open:()=>{throw Error('No fixture is a remote host');},
      list:async()=>({ok:true,model:{total:2,onlineCount:1,groups:[{name:'示例',devices:[
        {id:'A',name:'甲',online:true},{id:'B',name:'乙',online:false}
      ]}]}})
    };
  });
  await page.goto(origin+'/devices.html');
  await page.locator('[data-node-id=A]').click();
  const connect=page.locator('#actConnect');
  const setPalette=(mode,palette)=>page.evaluate(([m,p])=>window.setPalette(m,p),[mode,palette]);
  for (const id of golden) {
    const accent=palettes[id].accent;
    await setPalette('dark',{mode:'dark',accent});
    await expect(connect).toBeEnabled();
    await expect(connect).toHaveCSS('background-color',rgb(accent));
    await expect(connect).toHaveCSS('color','rgb(0, 0, 0)');
    await page.keyboard.press('Tab');
    await connect.focus();
    await expect(connect).toHaveCSS('outline-color',rgb(accent));
    expect(await css(page.locator('.row.sel'),'boxShadow')).toContain(rgb(accent));
    await expect(page.locator('.dot.on')).not.toHaveCSS('background-color',rgb(accent));
    await expect(page.locator('#actFiles')).not.toHaveCSS('background-color',rgb(accent));
    await setPalette('light',{mode:'dark',accent});
    await expect(connect).not.toHaveCSS('background-color',rgb(accent));
  }
  await setPalette('dark',{mode:'dark',accent:palettes[golden[0]].accent});
  await page.locator('[data-node-id=B]').click();
  await expect(connect).toBeDisabled();
  await expect(connect).not.toHaveCSS('background-color',rgb(palettes[golden[0]].accent));
  await page.evaluate(()=>window.clearModel());
  await expect(page.locator('.row')).toHaveCount(0);
  expect(await page.locator('html').evaluate(el=>el.style.getPropertyValue('--qf-account-accent'))).toBe('');
  expect(errors).toEqual([]);
});

test('Windows dialog actions share dimensions and respect reduced motion and danger ink',async({page})=>{
  const errors=await offline(page,win,null,true);
  await page.emulateMedia({reducedMotion:'reduce'});
  for (const [name,selector] of [['about','#check'],['license-gate','#claimBtn'],['force-update','#forceBtn'],['lock','#lockConfirmGo']]) {
    await page.goto(origin+'/'+name+'.html');
    await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
    await expect(page.locator('body[data-qf-actions]')).toHaveCount(1);
    const button=page.locator(selector);
    await expect(button).toHaveCSS('font-size','14px');
    await expect(button).toHaveCSS('border-radius','8px');
    await expect(button).toHaveCSS('transition-duration','0s');
    if (name === 'lock') {
      await expect(button).toHaveCSS('color','rgb(255, 255, 255)');
      await expect(button).toHaveCSS('background-color','rgb(220, 38, 38)');
    }
  }
  expect(errors).toEqual([]);
});
