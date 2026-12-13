// 3.0 受限入口。使用真实 index 和脚本，所有网络请求均由内存桩终结。不连真实账号、设备或支付。
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const web = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://fixture.invalid';
const expiry = Date.parse('2025-11-01T00:00:00+08:00');
const paid = { ok:true, username:'sample', hasKey:true, webEnabled:true, webBy:'paid', decision:{allow:true,code:'OK'} };
const denied = (code, extra={}) => ({ ...paid, webBy:null, webEnabled:false, decision:{allow:false,code}, ...extra });
const expired = denied('G5',{keyExpiresMs:null, decision:{ allow:false,code:'G5',keyExpiresMs:expiry }, entitlement:{ proActive:true }});
const freeze = denied('BAN_UNTIL',{activeBan:{code:'B8',permanent:false,endsAt:expiry,id:'internal-id',reason:'private-only'},decision:{allow:false,code:'BAN_UNTIL',banCategory:'公开说明'}});
const perm = denied('BAN_PERM',{activeBan:{code:'B9',permanent:true,id:'internal-id'}});
const business = /^\/(home|points|friends|profile|console-engine|forum|theme)\//;
async function fixture(page, me, options={}) {
  const state = { me, calls:[], errors:[], signIn:null };
  page.on('pageerror', e=>state.errors.push(String(e)));
  if (options.cache) await page.addInitScript(license=> {
    localStorage.setItem('qf-console-cache', JSON.stringify({user:license.username,license,isAdmin:true,at:Date.now()}));
  }, options.cache);
  await page.route('**/*', async r=>{
    const u=new URL(r.request().url());
    if (u.origin !== origin) return r.abort();
    const p=u.pathname;
    if (p==='/' || /\.(js|mjs|css|png|html|json|ico|svg)$/.test(p)) {
      const f=path.resolve(web, p==='/'?'index.html':p.slice(1));
      return f.startsWith(web) && fs.existsSync(f) && fs.statSync(f).isFile() ? r.fulfill({path:f}) : r.fulfill({status:404});
    }
    state.calls.push(p);
    if (p==='/license/api/me') return r.fulfill({status:state.offline ? 503 : (state.me ? 200:401),json:state.offline ? {ok:false}:state.me || {ok:false}});
    if (p==='/theme/api/list' && options.themes) return r.fulfill({json:await options.themes(state)});
    if (p==='/theme/api/select' && options.select) return r.fulfill({json:await options.select(state)});
    if (p==='/home/api/stats') return r.fulfill({json:{ok:true,isAdmin:!!options.admin,devices:[],displayName:'Sample'}});
    if (p==='/qf-login') return r.fulfill({status:200,headers:state.signIn || {},body:''});
    if (p==='/license/api/pay/orders' && r.request().method()==='POST' && options.failFirst && !state.failed) {
      state.failed=true; return r.fulfill({status:400,json:{ok:false,msg:'无订单，模拟拒绝'}});
    }
    if (p==='/license/api/pay/orders' && r.request().method()==='POST') return r.fulfill({json:{ok:true,order:{id:'fixture',status:'pending_pay',remainingSec:880}}});
    if (p==='/license/api/pay/orders/fixture/recognize') return r.fulfill({json:{ok:true,found:false}});
    if (p==='/license/api/pay/orders/fixture/submit') return r.fulfill({json:{ok:true,order:{id:'fixture',status:options.submit || 'reviewing'}}});
    if (p==='/license/api/pay/orders') return r.fulfill({json:{ok:true,orders:state.orders || []}});
    return r.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#home');
  await page.waitForFunction(()=>!document.querySelector('#authRoot').hidden || !document.querySelector('#shellRoot').hidden);
  return state;
}
const refresh=page=>page.evaluate(()=>checkSession(true,{force:true}));
async function syntheticLogin(page) {
  await page.locator('#li-user').fill('sample');
  await page.locator('#li-pass').fill('fixture-not-real');
  await page.locator('#li-btn').click();
}

for (const [label,me,output] of [
  ['G1 missing key',denied('G1',{hasKey:false}),'NO_KEY'],
  ['G1 pending activation',denied('G1',{keyLifecycle:'unactivated'}),'G1'],
  ['G2 expired trial',denied('G2',{trialExpiresMs:expiry}),'G2'],
  ['G4 unavailable web',denied('G4'),'G4'],
  ['software-eligible trial is not Web eligibility',{...paid,keyPlan:'trial',webEnabled:false,webBy:null},'G4'],
  ['Pro without paid Web is not Web eligibility',{...paid,webEnabled:false,webBy:null,entitlement:{proActive:true}},'G4'],
  ['expired paid, still Pro',expired,'G5'],
  ['missing entitlement is not a new user',{ok:true,username:'sample',hasKey:false},'PENDING'],
  ['missing web flag, software allow only',{ok:true,username:'sample',hasKey:true,decision:{allow:true}},'PENDING'],
  ['unknown decision',denied('unknown'),'PENDING'],
]) {
  test(label+' · cold boot, route change, heartbeat',async ({page})=>{
    const s=await fixture(page,me);
    await expect(page.locator('#shellRoot')).toBeHidden();
    await expect(page.locator('[data-restricted]')).toHaveAttribute('data-restricted',output);
    await expect(page.locator('#gt-support')).toBeVisible();
    await expect(page.locator('#gt-logout')).toBeVisible();
    if (['NO_KEY','G5','PENDING'].includes(output)) await expect(page.locator('#gt-claim')).toHaveCount(0);
    if (output==='PENDING') await expect(page.locator('#gt-buy')).toHaveCount(0);
    if (['G2','G5'].includes(output)) await expect(page.locator('#authRoot')).toContainText('2025');
    await page.evaluate(async()=>{ location.hash='#profile'; await heartbeat(); });
    await expect(page.locator('#shellRoot')).toBeHidden();
    expect(s.calls.filter(x=>business.test(x))).toEqual([]);
    expect(s.errors).toEqual([]);
  });
}
test('cached paid user rechecked; G5 purchase copy and eligibility recovery require explicit grants', async ({page})=>{
  const s=await fixture(page,expired,{cache:paid});
  await expect(page.locator('#gt-buy')).toHaveText('续费密钥');
  await page.locator('#gt-buy').click();
  await expect(page.locator('#purList')).toBeVisible();
  await expect(page.locator('#gt-tools')).not.toContainText('我的订单');
  await expect(page.locator('#pur-orders')).toHaveCount(0);
  await page.locator('[data-plan]').first().click();
  expect(s.calls.some(x=>x.includes('/pay/'))).toBe(false);
  s.me={ok:true,username:'sample',decision:{allow:true}}; await refresh(page);
  await expect(page.locator('#shellRoot')).toBeHidden();
  await expect(page.locator('#gt-buy')).toHaveText('续费密钥');
  s.me=paid; await refresh(page); await expect(page.locator('#shellRoot')).toBeVisible();
  s.me=denied('G1',{hasKey:false,username:'another'}); await refresh(page);
  await expect(page.locator('#gt-buy')).toHaveText('购买密钥');
  await expect(page.locator('#authRoot')).not.toContainText('Sample');
  expect(s.errors).toEqual([]);
});
test('downgrade removes modal and prevents global shortcut; new identity starts clean', async ({page})=>{
  const s=await fixture(page,paid,{admin:true});
  await expect(page.locator('#shellRoot')).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.locator('#qfQuickJump')).toBeVisible();
  s.me=expired; await refresh(page);
  await expect(page.locator('#authRoot')).toBeVisible();
  await expect(page.locator('#qfQuickJump')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(page.locator('#qfQuickJump')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(await page.evaluate(()=>S.isAdmin)).toBe(false);
  expect(s.errors).toEqual([]);
});
test('active freeze uses only public reason; sticky status and appeal stay on narrow screen',async ({page})=>{
  await page.setViewportSize({width:320,height:560});
  const s=await fixture(page,freeze,{cache:paid});
  await expect(page.locator('#authRoot h1')).toContainText('冻结');
  await expect(page.locator('#authRoot')).toContainText('公开说明');
  await expect(page.locator('#authRoot')).not.toContainText(/private-only|internal-id|B8|违反平台规则/);
  await expect(page.locator('#bn-status,#bn-admin,#gt-buy')).toHaveCount(0);
  await page.locator('#bn-appeal').click();
  await page.locator('#ap-desc').fill('保留本账号草稿');
  await page.locator('#ap-btn').scrollIntoViewIfNeeded();
  await expect(page.locator('.account-restriction')).toBeInViewport();
  expect(await page.locator('.account-restriction').evaluate(el=>{
    const css=getComputedStyle(el);return ['Left','Right','Top','Bottom'].every(x=>css['border'+x+'Color']===css.color && parseFloat(css['border'+x+'Width'])>=1);
  })).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.evaluate(()=>BanLock.recheck(true));
  await expect(page.locator('#ap-desc')).toHaveValue('保留本账号草稿');
  await page.locator('#ap-tab-q').click(); await expect(page.locator('#apq-btn')).toBeVisible();
  s.me={...perm,username:'another'}; await refresh(page);
  await expect(page.locator('#ap-desc')).toHaveCount(0);
  await expect(page.locator('#authRoot')).not.toContainText('sample');
  await expect(page.locator('#authRoot')).toContainText('永久封禁');
  expect(s.calls.filter(x=>business.test(x))).toEqual([]);
  expect(s.errors).toEqual([]);
});
test('a successful identity response with active ban never starts shell work on sign-in',async ({page})=>{
  const s=await fixture(page,null);
  s.me=perm; await syntheticLogin(page);
  await expect(page.locator('#bn-appeal')).toBeVisible();
  await expect(page.locator('#bn-support')).toBeVisible();
  await expect(page.locator('#authRoot')).not.toContainText('违反平台规则');
  expect(s.calls.filter(x=>business.test(x))).toEqual([]);
  expect(s.errors).toEqual([]);
});
for (const [result,mode] of [['frozen','frozen'],['banned','frozen'],['banned','banned'],['locked','unknown']]) {
  test('no-session sign-in '+result+' / '+mode+' clears prior tools and business links',async ({page})=>{
    const s=await fixture(page,null);
    await page.locator('[data-act=go-purchase]').click();
    await expect(page.locator('#purList')).toBeVisible();
    s.signIn={'x-qf-login-result':result,'x-qf-ban-view':Buffer.from(JSON.stringify({mode,permanent:false,endsAt:expiry})).toString('base64url')};
    await syntheticLogin(page);
    await expect(page.locator('#li-freeze')).toBeVisible();
    await expect(page.locator('#purList,[data-act=go-register]:visible,[data-api-manual]:visible,[data-act=go-status]:visible,[data-act=go-purchase]:visible')).toHaveCount(0);
    await expect(page.locator('#li-freeze')).not.toContainText('违反平台规则');
    if (result==='banned') await expect(page.locator('#li-freeze')).toContainText('2025');
    await page.locator('#li-freeze button').click();
    await expect(page.locator('#ap-tab-q')).toBeVisible();
    await page.locator('#li-user').fill('changed');
    await expect(page.locator('[data-act=go-register]')).toBeVisible();
    await expect(page.locator('#authTools')).toBeEmpty();
    expect(await page.evaluate(()=>S.auth)).not.toBe('in');
    expect(s.calls.filter(x=>business.test(x))).toEqual([]);
    expect(s.errors).toEqual([]);
  });
}
test('unban followed by expiry is restricted, not restored business access',async({page})=>{
  const s=await fixture(page,perm);
  s.me=expired;
  await page.evaluate(()=>BanLock.recheck(true));
  await expect(page.locator('#shellRoot')).toBeHidden();
  await expect(page.locator('#gt-buy')).toHaveText('续费密钥');
  await expect(page.locator('#toasts')).not.toContainText('恢复正常');
  expect(s.errors).toEqual([]);
});
test('paid normal and paid Pro pass with server eligibility; revoked web flags take effect in place', async({page})=>{
  const s=await fixture(page,paid);
  await expect(page.locator('#shellRoot')).toBeVisible();
  s.me={...paid,entitlement:{proActive:true}}; await refresh(page);
  await expect(page.locator('#shellRoot')).toBeVisible();
  s.me={...s.me,webEnabled:false,webBy:null}; await refresh(page);
  await expect(page.locator('#shellRoot')).toBeHidden();
  await expect(page.locator('[data-restricted]')).toHaveAttribute('data-restricted','G4');
  expect(s.errors).toEqual([]);
});
async function submitLocalReceipt(page) {
  await page.locator('[data-plan]').first().click();
  await page.locator('[data-act=buy]').first().click();
  await page.locator('[data-act=paid]').click();
  await page.locator('[data-ono]').fill('1234567890');
  // Synthetic bytes only. The fixture intercepts every path; no upload leaves the test process.
  await page.locator('[data-shot]').setInputFiles({name:'local.png',mimeType:'image/png',buffer:Buffer.from('inert fixture')});
  await page.locator('[data-act=submit]').click();
  await expect(page.locator('[data-act=submit]')).toHaveCount(0);
}
test('R-015 · reviewing is not completed; prompt once on confirmed completion, isolated by account and refresh',async({page})=>{
  const s=await fixture(page,paid);
  await page.evaluate(()=>location.hash='#purchase');
  await submitLocalReceipt(page);
  await expect(page.locator('[data-drawer]:visible')).toContainText('正在核对');
  await expect.poll(()=>page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('qf-manual:') && sessionStorage.getItem(k)==='waiting').length)).toBe(1);
  await expect(page.locator('#modalRoot [role=dialog]')).toHaveCount(0);
  s.orders=[{id:'fixture',status:'reviewing',canViewKey:true}];
  await page.evaluate(()=>location.hash='#orders');
  await expect(page.locator('[data-order=fixture]')).toBeVisible();
  await expect(page.locator('#modalRoot [role=dialog]')).toHaveCount(0);
  s.orders=[{id:'fixture',status:'completed'}];
  s.me={...paid,username:'other'}; await refresh(page);
  await expect(page.locator('[data-order=fixture]')).toBeVisible();
  await expect(page.locator('#modalRoot [role=dialog]')).toHaveCount(0);
  s.me=paid; await refresh(page);
  await expect(page.locator('#modalRoot h3')).toHaveText('是否下载API说明书？');
  await page.locator('#modalRoot .mops button').first().click();
  await page.reload(); await expect(page.locator('#shellRoot')).toBeVisible();
  await page.evaluate(()=>location.hash='#orders');
  await expect(page.locator('[data-order=fixture]')).toBeVisible();
  await expect(page.locator('#modalRoot [role=dialog]')).toHaveCount(0);
  expect(s.calls.filter(x=>x.endsWith('/submit'))).toHaveLength(1);
  expect(s.errors).toEqual([]);
});
test('G5 · restricted renewal does not offer order list, claim, or API manual while reviewing',async({page})=>{
  const s=await fixture(page,expired);
  await page.locator('#gt-buy').click();
  await submitLocalReceipt(page);
  await expect(page.locator('#gt-tools')).not.toContainText('我的订单');
  await expect(page.locator('[data-act=orders],#gt-claim,#modalRoot .modal')).toHaveCount(0);
  await page.locator('[data-act=leave]').click();
  await expect(page.locator('#toasts')).not.toContainText('待支付');
  expect(s.calls.filter(x=>x.endsWith('/submit'))).toHaveLength(1);
  expect(s.errors).toEqual([]);
});
test('R-015 · completed receipt with no saved pending purchases is not a prompt trigger',async({page})=>{
  const s=await fixture(page,paid);
  s.orders=[{id:'old',status:'completed'}];
  await page.evaluate(()=>location.hash='#orders');
  await expect(page.locator('[data-order=old]')).toBeVisible();
  await expect(page.locator('#modalRoot .modal')).toHaveCount(0);
});
test('unconfirmed grant after unban does not announce recovery or expose a cached shell',async({page})=>{
  const s=await fixture(page,freeze);
  let n=0;
  await page.route('**/license/api/me',r=>++n===1 ? r.fulfill({json:paid}) : r.fulfill({status:503,json:{ok:false}}));
  await page.evaluate(()=>BanLock.recheck(true));
  await expect(page.locator('#shellRoot')).toBeHidden();
  await expect(page.locator('#bn-support')).toBeVisible();
  await expect(page.locator('#toasts')).not.toContainText('恢复正常');
  expect(s.errors).toEqual([]);
});

test('guest order preview only; sign-in returns to focused identity field without payment',async({page})=>{
  const s=await fixture(page,null);
  await page.locator('[data-act=go-purchase]').click();
  await page.locator('[data-plan]').first().click();
  await page.locator('[data-act=guest-login]').click();
  await expect(page.locator('#li-user')).toBeFocused();
  await expect(page.locator('#purList')).toHaveCount(0);
  expect(s.calls.filter(x=>x.includes('/pay/'))).toHaveLength(0);
  expect(s.errors).toEqual([]);
});
test('order rejection is visible; only an explicit retry can request a second order',async({page})=>{
  const s=await fixture(page,expired,{failFirst:true});
  await page.locator('#gt-buy').click(); await page.locator('[data-plan]').first().click();
  const orders=()=>s.calls.filter(x=>x==='/license/api/pay/orders').length;
  expect(orders()).toBe(0);
  await page.locator('[data-act=buy]').click();
  await expect(page.locator('[data-act=buy-retry]')).toBeVisible();
  expect(orders()).toBe(1);
  await page.locator('[data-act=buy-retry]').click();
  await expect(page.locator('[data-act=paid]')).toBeVisible();
  expect(orders()).toBe(2);
  expect(s.errors).toEqual([]);
});
test('cold cache without fresh confirmation cannot open hidden routes or account themes',async({page})=>{
  const s=await fixture(page,null,{cache:paid});
  await expect(page.locator('#loginForm')).toBeVisible();
  await page.evaluate(()=>{location.hash='#profile'});
  await expect(page.locator('#shellRoot')).toBeHidden();
  expect(s.calls.filter(x=>business.test(x))).toEqual([]);
  expect(s.errors).toEqual([]);
});
test('cold verification exception respects an already active account restriction',async({page})=>{
  await page.addInitScript(()=>{
    const original=window.fetch.bind(window);
    window.fetch=(url,...opts)=>{
      if (String(url)==='/license/api/me') {
        // Trigger a post-render display/caching exception, not an auth override.
        Cache.save = () => {
          if (BanLock.active()) { window.failedAfterLock=true; throw new Error('synthetic cache failure'); }
        };
      }
      return original(url,...opts);
    };
  });
  const s=await fixture(page,perm,{cache:paid});
  await expect(page.locator('#bn-appeal')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>window.failedAfterLock === true && waitingForColdIdentity===false)).toBe(true);
  await expect(page.locator('#loginForm')).toHaveCount(0);
  await expect(page.locator('#shellRoot')).toBeHidden();
  expect(s.calls.filter(x=>business.test(x))).toEqual([]);
});
const normalTheme={id:'classic',name:'经典黑白',mode:'light',tier:'normal',iconStyle:'line',colors:{bg:'#ffffff',surface:'#f7f7f8',accent:'#111113'}};
const proTheme={id:'pro-black-gold',name:'黑金',mode:'dark',tier:'pro',iconStyle:'gold',colors:{bg:'#0a0a0a',surface:'#161310',accent:'#c9a45c'}};
const catalog=(theme=normalTheme,proActive=false)=>({ok:true,selected:theme.id,theme,themes:[normalTheme,{...proTheme,locked:!proActive}],proActive});
const proPaid={...paid,entitlement:{proActive:true}};
const profile=page=>page.evaluate(()=>{location.hash='#profile';});
test('theme catalog failure is recoverable only inside profile, invalid selection is not success',async({page})=>{
  let data={ok:true};
  const s=await fixture(page,paid,{themes:()=>data, select:()=>({ok:true})});
  await expect(page.locator('#qfThemeCard')).toHaveCount(0);
  await profile(page); await expect(page.locator('#qfThemeMsg')).toContainText('暂不可用');
  data=catalog(normalTheme,true); data.themes.push(null);
  await page.locator('#qfThemeCard button').click();
  await expect(page.locator('#qfThemeMsg')).toContainText('暂不可用');
  data=catalog();
  await page.locator('#qfThemeCard button').click();
  await expect(page.locator('[data-theme-id=pro-black-gold]')).toBeDisabled();
  await page.locator('[data-theme-id=classic]').click();
  await expect(page.locator('#qfThemeMsg')).toContainText('暂不可用');
  await expect(page.locator('#qfThemeMsg')).not.toContainText('已应用');
  expect(s.errors).toEqual([]);
});
test('late Pro theme response cannot repaint another account or a restricted surface',async({page})=>{
  let release; const hold=new Promise(r=>release=r);
  const s=await fixture(page,proPaid,{themes:async st=>st.me.username==='sample'?hold:catalog()});
  await expect.poll(()=>s.calls.filter(x=>x==='/theme/api/list').length).toBe(1);
  s.me={...paid,username:'other'}; await refresh(page);
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
  const done=page.waitForResponse(r=>r.url().includes('/theme/api/list'));
  release(catalog(proTheme,true)); await done;
  await profile(page); await expect(page.locator('[data-theme-id=pro-black-gold]')).toBeDisabled();
  await expect(page.locator('html')).toHaveAttribute('data-pro-icon','standard');
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
  s.me={...expired,username:'other'}; await refresh(page);
  await expect(page.locator('#qfThemeCard')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-icon-style','gold');
  expect(s.calls.filter(x=>x==='/theme/api/list')).toHaveLength(2);
  expect(s.errors).toEqual([]);
});
test('late theme selection and stale global theme ID cannot silently restore old Pro state',async({page})=>{
  let release; const hold=new Promise(r=>release=r);
  await page.addInitScript(()=>{ if (window.top===window) localStorage.setItem('qf-theme-id','pro-black-gold'); });
  const s=await fixture(page,proPaid,{themes:st=>catalog(normalTheme,st.me.username==='sample'),select:()=>hold});
  await profile(page); await page.locator('[data-theme-id=pro-black-gold]').click();
  await expect(page.locator('#qfThemeMsg')).toContainText('正在保存');
  s.me={...paid,username:'other'}; await refresh(page);
  await expect(page.locator('[data-theme-id=pro-black-gold]')).toBeDisabled();
  const done=page.waitForResponse(r=>r.url().includes('/theme/api/select'));
  release(catalog(proTheme,true)); await done;
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
  await expect(page.locator('#qfThemeMsg')).not.toContainText('已应用');
  expect(await page.evaluate(()=>localStorage.getItem('qf-theme-id'))).toBeNull();
  expect(s.errors).toEqual([]);
});
test('theme and full/core icon downgrade together on expiration, including service failure',async({page})=>{
  let requests=0;
  const s=await fixture(page,{...paid,entitlement:{proActive:true,proUntil:Date.now()+2300}},{
    themes:()=> ++requests===1?catalog(proTheme,true):{ok:true,storageUnavailable:true,...catalog()}
  });
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','pro-black-gold');
  await expect(page.locator('html')).toHaveAttribute('data-pro-icon','pro');
  await profile(page); await expect(page.locator('#pf-theme-toggle')).toHaveAttribute('aria-checked','true');
  await expect(page.locator('html')).toHaveAttribute('data-pro-icon','standard',{timeout:3600});
  await expect(page.locator('html')).not.toHaveAttribute('data-qf-theme','pro-black-gold');
  await expect(page.locator('#qfThemeMsg')).toContainText('暂不可用');
  expect(s.errors).toEqual([]);
});

test('real Web styles consume Pro palette, respect manual shell light, and clear on expiry',async({page})=>{
  const pro = {...proTheme,colors:{...proTheme.colors,text:'#f5ead2'}};
  const s=await fixture(page,proPaid,{themes:st=>st.me.entitlement?.proActive?catalog(pro,true):catalog()});
  await expect(page.locator('html')).toHaveAttribute('data-qf-palette-mode','dark');
  await expect(page.locator('body')).toHaveCSS('background-color','rgb(10, 10, 10)');
  await expect(page.locator('body')).toHaveCSS('color','rgb(245, 234, 210)');
  await profile(page);
  await expect(page.locator('#qfThemeCard')).toHaveCSS('background-color','rgb(22, 19, 16)');
  const themeFile=page.getByLabel('选择主题图片',{exact:true});
  await expect(themeFile).toHaveJSProperty('type','file');
  expect((await page.locator('.qf-theme-file').boundingBox()).height).toBeGreaterThanOrEqual(44);
  await themeFile.focus();
  await expect(page.locator('.qf-theme-file')).toHaveCSS('outline-style','solid');
  await themeFile.blur();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content','#0a0a0a');
  const themeAttr=mode=>page.evaluate(m=>window.dispatchEvent(new CustomEvent('qf-theme-state',{detail:{mode:m,resolved:m}})),mode);
  await themeAttr('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await expect(page.locator('body')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await themeAttr('dark');
  await expect(page.locator('body')).toHaveCSS('background-color','rgb(10, 10, 10)');
  s.me=paid;
  await refresh(page);
  await expect(page.locator('html')).toHaveAttribute('data-qf-theme','classic');
  await expect(page.locator('html')).not.toHaveAttribute('data-qf-palette-mode','dark');
  await expect(page.locator('body')).toHaveCSS('background-color','rgb(8, 9, 10)');
  expect(s.errors).toEqual([]);
});
