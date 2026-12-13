// WEB244-IX-20261212：真实 Chrome 点击/返回、键盘、触摸和响应式证据。
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
let server,base;
test.beforeAll(async()=>{
  server=http.createServer((req,res)=>{
    const name=new URL(req.url,'http://local').pathname;
    const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.ico':'image/x-icon','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>{await new Promise(r=>server.close(r));});
const fulfill=(route,data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
const devices=Array.from({length:18},(_,i)=>({name:'工作电脑 '+String(i+1).padStart(2,'0'),os:'Windows 11',online:i===0,group:'办公设备',nodeid:'test-node-'+i}));
async function signedIn(page,{hash='',many=false}={}){
  const errors=[];page.on('pageerror',e=>errors.push(String(e)));page.ixErrors=errors;
  await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'test',displayName:'测试账号',at:Date.now()})));
  await page.route('**/api/**',r=>fulfill(r,{ok:false}));
  await page.route('**/api/friends/me',r=>fulfill(r,{ok:true,friends:[],sharesIn:[]}));
  await page.route('**/license/api/me',r=>fulfill(r,{ok:true,username:'test',hasKey:true,webEnabled:true,planName:'30 日套餐',displayStatus:'正常',keyPlan:'month',slots:{pc:1,pcMax:2,mobile:0,mobileMax:1}}));
  await page.route('**/home/api/stats',r=>fulfill(r,{ok:true,displayName:'测试账号',isAdmin:false,devices:many?devices:devices.slice(0,2)}));
  await page.goto(base+hash);await expect(page.locator('#shellRoot')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>!!S.stats&&!!S.license)).toBe(true);
  await expect(page.locator('#view')).not.toHaveAttribute('aria-busy','true');
}
async function go(page,route){await page.evaluate(r=>navigate(r),route);await expect(page.locator('#view')).not.toHaveAttribute('aria-busy','true');}
async function forumDraft(page){await go(page,'forum');await page.locator('#fo-body').fill('保留这段尚未提交的内容');}

test('Back restores the actual device list entry, tab, scroll and clicked row; Forward reopens detail',async({page})=>{
  await page.setViewportSize({width:1440,height:900});await signedIn(page,{many:true});
  await page.locator('#sidebar [data-nav="devices"]').click();
  await page.locator('[data-tab="mine"]').click();
  const last=page.locator('#devList [data-detail]').last();await last.scrollIntoViewIfNeeded();await last.focus();
  const y=await page.evaluate(()=>scrollY);await last.click();
  await expect(page.locator('#view h1')).toContainText('设备详情');
  await page.locator('#routeBack').click();
  await expect(page.locator('#view h1')).toHaveText('我的设备');
  await expect(page.locator('[data-tab="mine"]')).toHaveClass(/on/);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(y-20);
  await expect(last).toBeFocused();
  await page.evaluate(()=>history.forward());
  await expect(page.locator('#view h1')).toContainText('设备详情');
  expect(page.ixErrors).toEqual([]);
});

test('Back follows previous feature rather than always Home or the structural parent',async({page})=>{
  await signedIn(page);await go(page,'purchase');
  await page.locator('#topSearchIn').fill('工作电脑 01');await page.locator('#topSearchList [role="option"]').click();
  await expect(page.locator('#view h1')).toContainText('设备详情');
  await page.locator('[data-back]').click();await expect(page.locator('#view h1')).toHaveText('购买密钥');
  await page.locator('#routeForward').click();await expect(page.locator('#view h1')).toContainText('设备详情');
  await expect(page.locator('#toasts')).toContainText('已前进到设备详情');
});

test('direct deep link has breadcrumb and a safe parent fallback after refresh',async({page})=>{
  await signedIn(page,{hash:'#device/'+encodeURIComponent('工作电脑 02')});
  await expect(page.locator('#view h1')).toContainText('工作电脑 02');
  await expect(page.locator('.breadcrumbs a[href="#devices"]')).toBeVisible();
  await page.locator('#routeBack').click();await expect(page.locator('#view h1')).toHaveText('我的设备');
});

test('repeated routes are separate history entries and duplicate location events do not rerender',async({page})=>{
  await signedIn(page);await go(page,'devices');await go(page,'purchase');await go(page,'devices');
  const id=await page.evaluate(()=>_activeVisit.id);
  await page.evaluate(()=>history.back());await expect(page.locator('#view h1')).toHaveText('购买密钥');
  await page.evaluate(()=>history.back());await expect(page.locator('#view h1')).toHaveText('我的设备');
  expect(await page.evaluate(()=>_activeVisit.id)).not.toBe(id);
  const seq=await page.evaluate(()=>renderSeq);
  await page.evaluate(()=>{dispatchEvent(new PopStateEvent('popstate'));dispatchEvent(new HashChangeEvent('hashchange'));});
  expect(await page.evaluate(()=>renderSeq)).toBe(seq);
  await page.locator('#sidebar [data-nav="files"]').click();
  await expect(page.locator('#routeForward')).toBeDisabled();
});

test('canceling in-app departure preserves content; confirming leaves once',async({page})=>{
  await signedIn(page);await forumDraft(page);
  await page.locator('#sidebar [data-nav="devices"]').click();
  await expect(page.getByRole('dialog')).toContainText('未提交');
  await page.getByRole('button',{name:'留在此页',exact:true}).click();
  await expect(page.locator('#fo-body')).toHaveValue('保留这段尚未提交的内容');
  await page.locator('#sidebar [data-nav="devices"]').click();
  await page.getByRole('button',{name:'仍要离开',exact:true}).click();
  await expect(page.locator('#view h1')).toHaveText('我的设备');await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('native browser Back can be canceled without discarding the DOM, and confirmed on retry',async({page})=>{
  await signedIn(page);await go(page,'purchase');await forumDraft(page);
  await page.evaluate(()=>history.back());await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page).toHaveURL(/#forum$/);await page.getByRole('button',{name:'留在此页',exact:true}).click();
  await expect(page.locator('#fo-body')).toHaveValue('保留这段尚未提交的内容');
  await page.evaluate(()=>history.back());await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button',{name:'仍要离开',exact:true}).click();
  await expect(page.locator('#view h1')).toHaveText('购买密钥');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('native hash navigation during editing uses the same leave guard',async({page})=>{
  await signedIn(page);await forumDraft(page);
  await page.evaluate(()=>{location.hash='#devices';});await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button',{name:'留在此页',exact:true}).click();await expect(page).toHaveURL(/#forum$/);
  await expect(page.locator('#fo-body')).toHaveValue('保留这段尚未提交的内容');
});

test('transfer in progress warns on navigation and leaves its view intact on cancel',async({page})=>{
  await signedIn(page);await go(page,'files');await page.evaluate(()=>{QF_FILE_TASKS=1;});
  await page.locator('#sidebar [data-nav="devices"]').click();await expect(page.getByRole('dialog')).toContainText('文件仍在传输');
  await page.getByRole('button',{name:'留在此页',exact:true}).click();await expect(page).toHaveURL(/#files$/);
  await page.evaluate(()=>{QF_FILE_TASKS=0;});
});

test('navigation and card links support Ctrl-click in a new tab without rerouting the source',async({page,context})=>{
  await signedIn(page);const old=page.url();
  for(const selector of ['#sidebar [data-nav="devices"]','#homePay a[data-qf-route="purchase"]','#homeDev [data-detail] >> nth=0']){
    const popupPromise=context.waitForEvent('page');await page.locator(selector).click({modifiers:['Control']});
    const popup=await popupPromise;await popup.waitForLoadState('domcontentloaded');
    expect(popup.url()).toMatch(/#(devices|purchase|device\/.+)$/);expect(page.url()).toBe(old);await popup.close();
  }
});

test('quick jump supports keyboard wrap, recent pages, device details and IME composition',async({page})=>{
  await signedIn(page);await go(page,'purchase');await go(page,'devices');
  await page.keyboard.press('Control+k');await expect(page.locator('#topSearchIn')).toBeFocused();
  await expect(page.locator('#topSearchList')).toContainText('最近访问');
  await page.keyboard.press('ArrowUp');await expect(page.locator('#topSearchList [role="option"]').last()).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Escape');await expect(page.locator('#topSearchList')).toBeHidden();
  await page.locator('#topSearchIn').fill('工作电脑 02');
  await page.locator('#topSearchIn').dispatchEvent('keydown',{key:'Enter',isComposing:true});await expect(page).toHaveURL(/#devices$/);
  await page.keyboard.press('Enter');await expect(page.locator('#view h1')).toContainText('工作电脑 02');
  expect(await page.evaluate(()=>Sess.active)).toBe(false);expect(page.ixErrors).toEqual([]);
});

test('search result can be tapped on a touch device',async({browser})=>{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const page=await context.newPage();
  try{await signedIn(page);await page.locator('#topSearchIn').fill('工作电脑 02');await page.locator('#topSearchList [role="option"]').tap();await expect(page.locator('#view h1')).toContainText('工作电脑 02');}finally{await context.close();}
});

test('slow drawer navigation closes immediately, exposes pending feedback, and clears it on completion',async({page})=>{
  await page.setViewportSize({width:390,height:844});await signedIn(page);
  await page.evaluate(()=>{Views.friends=async function(view,p,seq){await new Promise(r=>window.ixRelease=r);if(seq===renderSeq)view.innerHTML='<h1>我的好友</h1>';};});
  await page.locator('#burgerBtn').click();await page.locator('#drawer [data-nav="friends"]').click();
  await expect(page.locator('#drawer')).not.toHaveClass(/open/);await expect(page.locator('#routeLoading')).toContainText('正在打开');
  await expect(page.locator('#drawer [data-nav="friends"]')).toHaveAttribute('aria-current','page');
  await expect(page.locator('#drawer [data-nav="friends"]')).toHaveAttribute('aria-busy','true');
  await page.evaluate(()=>window.ixRelease());await expect(page.locator('#view h1')).toHaveText('我的好友');
  await expect(page.locator('#routeLoading')).toBeHidden();await expect(page.locator('#drawer [data-nav="friends"]')).not.toHaveAttribute('aria-busy','true');
});

test('late route completion cannot restore old focus or scroll over a newer page',async({page})=>{
  await signedIn(page);
  await page.evaluate(()=>{Views.friends=async function(view,p,seq){await new Promise(r=>window.ixRelease=r);if(seq===renderSeq)view.innerHTML='<h1>迟到页面</h1>';};navigate('friends');});
  await expect(page.locator('#routeLoading')).toBeVisible();await go(page,'purchase');
  await page.evaluate(()=>window.ixRelease());await expect(page.locator('#view h1')).toHaveText('购买密钥');
  await expect(page.locator('#view h1')).toBeFocused();await expect(page.locator('#routeLoading')).toBeHidden();
});

test('busy dialog blocks background and dismissal; failed action retains data and reports inline',async({page})=>{
  await signedIn(page);
  await page.evaluate(()=>showModal('保存设置','<input aria-label="设置值" value="保留内容">',[{label:'保存',onClick:()=>new Promise((r,j)=>window.ixReject=j)}]));
  await expect(page.getByRole('textbox',{name:'设置值'})).toBeFocused();
  await page.getByRole('button',{name:'保存',exact:true}).click();await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();await expect(page.getByRole('button',{name:'关闭对话框'})).toBeDisabled();
  await expect(page.locator('#shellRoot')).toHaveAttribute('inert','');
  await page.evaluate(()=>window.ixReject(Error('test offline')));await expect(page.locator('.modal-feedback')).toContainText('输入内容已保留');
  await expect(page.getByRole('textbox',{name:'设置值'})).toHaveValue('保留内容');await expect(page.getByRole('button',{name:'保存',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'关闭对话框'}).click();await expect(page.locator('#shellRoot')).not.toHaveAttribute('inert','');
});

for(const width of [320,390,820,1440]){
  test('cards and actions remain readable without page overflow at '+width+'px',async({page},testInfo)=>{
    await page.setViewportSize({width,height:900});await signedIn(page);
    for(const route of ['home','devices','purchase','profile']){
      if(route!=='home')await go(page,route);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      for(const card of await page.locator('#view .card:visible, #view .planitem:visible').all()){
        const box=await card.boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width+1);
      }
      if([390,1440].includes(width))await page.screenshot({path:testInfo.outputPath(route+'-'+width+'.png'),fullPage:true});
    }
    expect(page.ixErrors).toEqual([]);
  });
}


test('profile editor expands on demand; rejected save and clear keep unsaved nickname',async({page})=>{
  await signedIn(page);await page.route('**/profile/api/me',r=>fulfill(r,{ok:true,username:'test',nickname:'原昵称',effectiveNickname:'原昵称'}));
  await page.route('**/profile/mod/submit',r=>fulfill(r,{ok:false},503));
  await go(page,'profile');await expect(page.locator('#pfEditorPanel')).toBeHidden();
  await page.locator('#pf-edit').click();await expect(page.locator('#pf-edit')).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('#pfNick')).toBeFocused();await page.locator('#pfNick').fill('尚未保存的新昵称');
  await page.locator('#pf-nick-save').click();await expect(page.locator('#pf-nick-save')).toBeEnabled();
  await expect(page.locator('#pfNick')).toHaveAttribute('data-dirty','1');await expect(page.locator('#pfNick')).toHaveValue('尚未保存的新昵称');
  await page.locator('#pf-nick-clear').click();await page.getByRole('dialog').getByRole('button',{name:'清除',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('#pfNick')).toHaveValue('尚未保存的新昵称');
  await page.locator('#sidebar [data-nav="devices"]').click();await expect(page.getByRole('dialog')).toContainText('未提交');
  await page.getByRole('button',{name:'留在此页',exact:true}).click();await expect(page.locator('#pfNick')).toHaveValue('尚未保存的新昵称');
});

test('successful nickname save cannot clear the dirty state of text typed during the request',async({page})=>{
  await signedIn(page);let nickname='原昵称',release;
  await page.route('**/profile/api/me',r=>fulfill(r,{ok:true,username:'test',nickname,effectiveNickname:nickname}));
  await page.route('**/profile/mod/submit',async r=>{await new Promise(resolve=>release=resolve);nickname='已提交的昵称';await fulfill(r,{ok:true,applied:true});});
  await go(page,'profile');await page.locator('#pf-edit').click();await page.locator('#pfNick').fill('已提交的昵称');await page.locator('#pf-nick-save').click();
  await page.locator('#pfNick').fill('请求期间继续编辑');await expect.poll(()=>typeof release).toBe('function');release();
  await expect(page.locator('#pf-nick-save')).toBeEnabled();await expect(page.locator('#pfNick')).toHaveValue('请求期间继续编辑');
  await expect(page.locator('#pfNick')).toHaveAttribute('data-dirty','1');
});

test('copy link omits query credentials and offers a selected fallback when clipboard is unavailable',async({page})=>{
  await signedIn(page);await go(page,'purchase');
  await page.evaluate(()=>{history.replaceState(history.state,'','/?test_secret=example#purchase');Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});});
  await page.locator('#copyRouteLink').click();const input=page.getByRole('textbox',{name:'当前页面链接'});
  await expect(input).toBeFocused();expect(await input.inputValue()).toBe(base+'/#purchase');
  expect(await input.evaluate(el=>el.selectionStart===0&&el.selectionEnd===el.value.length)).toBe(true);
});

test('layout 244: drawer close is reachable at 320px and restores focus',async({page})=>{
  await page.setViewportSize({width:320,height:640});await signedIn(page);
  await page.locator('#burgerBtn').click();
  const close=page.locator('#drawer .drawer-close');
  await expect(close).toBeVisible();
  const b=await close.boundingBox();expect(b.width).toBeGreaterThanOrEqual(44);expect(b.x+b.width).toBeLessThanOrEqual(320);
  await close.click();await expect(page.locator('#drawer')).not.toHaveClass(/open/);
  await expect(page.locator('#burgerBtn')).toBeFocused();
});
test('layout 244: short dialog scrolls and long actions remain reachable',async({page})=>{
  await page.setViewportSize({width:320,height:440});await signedIn(page);
  await page.evaluate(()=>showModal('长标题'.repeat(8),'<p>'+('长内容 '.repeat(300))+'</p>',[{label:'取消'},{label:'确认并保存本次编辑内容',primary:true}]));
  const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
  const action=dialog.getByRole('button',{name:'确认并保存本次编辑内容'});
  await action.scrollIntoViewIfNeeded();await action.click();await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('layout 244: account menu stays in mobile viewport',async({page})=>{
  await page.setViewportSize({width:320,height:640});await signedIn(page);
  await page.locator('#acctChip').click();const menu=page.locator('#acctMenu');await expect(menu).toBeVisible();
  const b=await menu.boundingBox();expect(b.x).toBeGreaterThanOrEqual(0);expect(b.x+b.width).toBeLessThanOrEqual(321);expect(b.width).toBeGreaterThanOrEqual(190);
test.describe('2.4.4 My Files mobile layout',()=>{
  test.use({isMobile:true,hasTouch:true,deviceScaleFactor:3});
  for(const width of [320,390,430]){
    test('long inbox and sent names fit the viewport at '+width,async({page})=>{
      await page.setViewportSize({width,height:900});
      await signedIn(page);
      const filename='q'.repeat(230)+'.zip';
      const sample={id:'synthetic-1',filename,size:2048,createdAt:Date.now(),expiresAt:Date.now()+3600000};
      await page.route('**/license/api/files/sent',r=>fulfill(r,{ok:true,files:[sample]}));
      await page.route('**/license/api/files/inbox?*',r=>fulfill(r,{ok:true,files:[sample]}));
      await page.locator('#burgerBtn').click();
      await page.locator('#drawer [data-nav="files"]').click();
      await expect(page.locator('#view h1')).toHaveText('我的文件');
      await expect(page.locator('#drawer')).not.toHaveClass(/open/);
      await expect(page.locator('#inboxList b').first()).toHaveText(filename);
      await expect(page.locator('#sentList b').first()).toHaveText(filename);
      await expect(page.getByRole('button',{name:'下载',exact:true}).first()).toBeVisible();
      await page.locator('#fileSendBox .fs-file').setInputFiles({name:filename,mimeType:'application/zip',buffer:Buffer.from('fixture-only')});
      await expect(page.locator('#fileSendBox .fs-chosen')).toContainText(filename);
      const layout=await page.evaluate(()=>({
        viewport:document.documentElement.clientWidth,
        content:document.documentElement.scrollWidth,
        inner:innerWidth, scale:visualViewport.scale,
        actions:[...document.querySelectorAll('#inboxList .ops button,#sentList .ops button')].map(el=>Math.ceil(el.getBoundingClientRect().right)),
        meta:document.querySelector('meta[name=viewport]').content,
      }));
      console.log('files viewport', width, JSON.stringify(layout));
      expect(layout.content).toBeLessThanOrEqual(layout.viewport+1);
      expect(layout.inner).toBeLessThanOrEqual(width+1);
      expect(layout.scale).toBeCloseTo(1,2);
      expect(layout.actions.length).toBeGreaterThan(0);
      expect(layout.actions.every(right=>right<=width+1)).toBe(true);
      expect(layout.meta).not.toMatch(/user-scalable=no|maximum-scale/i);
    });
  }
});
