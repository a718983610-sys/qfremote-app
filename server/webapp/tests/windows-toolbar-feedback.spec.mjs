// The packaged local toolbar receives inert notifications. No native IPC or device actions.
import { test, expect } from '@playwright/test';
const base = new URL('../../../windows/', import.meta.url);
const feedback = (page,value) => page.evaluate(f=>events.onShotFeedback(f),value);
const message = '许可信息读取失败，请检查网络后重试。';

test.beforeEach(async ({page})=>{
  await page.route('**/*',r=>r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*',ws=>ws.close());
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:1280,height:52});
  await page.clock.install();
  await page.addInitScript(()=>{
    window.events={};
    window.faults=[];
    addEventListener('error',e=>faults.push(e.message));
    addEventListener('unhandledrejection',e=>faults.push(String(e.reason)));
    window.qfNav=new Proxy({
      getVersion:async()=>'3.0.0', getAutoLaunch:async()=>false,
      getUiState:async()=>({zoomPercent:100}), getUpdateState:async()=>({phase:'idle'}), getProbe:async()=>null
    },{get(target,key){
      if (key in target) return target[key];
      if (key.startsWith('on')) return fn=>{events[key]=fn;};
      throw Error('Unexpected action: '+key);
    }});
  });
  await page.goto(new URL('toolbar.html',base).href);
});
test.afterEach(async ({page})=>{ expect(await page.evaluate(()=>faults)).toEqual([]); });

test('Toolbar feedback: a replacement owns its timer, expiry empties the live region',async({page})=>{
  const box=page.locator('#toast');
  await feedback(page,{ok:false,text:message});
  await page.clock.fastForward(3200);
  await feedback(page,{ok:true,text:'操作完成'});
  await page.clock.fastForward(1600);
  await expect(box).toHaveText('操作完成');
  await expect(box).toHaveClass(/show/);
  await expect(box).not.toHaveClass(/bad/);
  await page.clock.fastForward(3000);
  await expect(box).not.toHaveClass(/show/);
  await expect(box).toHaveText('');
  expect(await box.getAttribute('title')).toBeNull();
});

test('Toolbar feedback: invalid messages never inherit success or show unverified copy',async({page})=>{
  const box=page.locator('#toast');
  await feedback(page,{ok:true,text:'已完成'});
  for (const value of [{ok:'false',text:'已完成'},null,{ok:true,text:42},{ok:true,text:'  '},
      {ok:true,error:'no',text:'已完成'},{ok:true,stale:true,text:'已完成'}]){
    await feedback(page,value);
    await expect(box).toHaveClass(/bad/);
    await expect(box).toContainText('未确认');
    await expect(box).not.toContainText(/已完成|undefined|42/);
  }
});

test('Toolbar feedback: Escape dismisses only the local notice, not the tools or keyboard focus',async({page})=>{
  await page.evaluate(()=>events.onViewState('session',{title:'示例',focus:false,inputHere:false}));
  const tools=page.locator('#desktopTools');
  await tools.focus();
  await page.keyboard.press('Enter');
  await feedback(page,{ok:false,text:message});
  await page.keyboard.press('Escape');
  await expect(page.locator('#toast')).not.toHaveClass(/show/);
  await expect(tools).toBeFocused();
  await expect(tools).toHaveAttribute('aria-expanded','true');
  await page.keyboard.press('Escape');
  await expect(tools).toHaveAttribute('aria-expanded','false');
});

test('Toolbar feedback: complete text is plain, readable on hover and cleared on click',async({page})=>{
  const box=page.locator('#toast');
  const detail='<b>未成功</b> '+message.repeat(8);
  await feedback(page,{ok:false,text:detail});
  await expect(box).toHaveAttribute('title',detail);
  await expect(box.locator('b')).toHaveCount(0);
  await box.hover();
  await page.clock.fastForward(5200);
  await expect(box).toHaveClass(/show/);
  await box.click();
  await expect(box).toHaveText('');
  expect(await box.getAttribute('title')).toBeNull();
});

test('Toolbar feedback: a keyboard probe replaces the notice without leaving stale text',async({page})=>{
  const probe=page.locator('#probe');
  await feedback(page,{ok:false,text:message});
  await probe.focus();
  await page.keyboard.press('Enter');
  await expect(probe).toHaveAttribute('aria-expanded','true');
  await expect(page.locator('#toast')).toHaveText('');
  await expect(page.locator('#pdetail')).toContainText('检测');
  await page.keyboard.press('Escape');
  await expect(probe).toHaveAttribute('aria-expanded','false');
});

for(const theme of ['light','dark']) {
  test('Toolbar feedback: long messages never cover focus, cancel or the window controls / '+theme,async({page})=>{
    await page.evaluate(t=>{events.onThemeState(t); events.onStatus({state:'reconnecting',attempt:2,maxAttempts:5});},theme);
    await feedback(page,{ok:false,text:message.repeat(9)});
    for(const width of [900,1020,1280,1600]){
      await page.setViewportSize({width,height:52});
      await page.clock.fastForward(50);
      for(const id of ['navFriends','navHomePage','probe']){
        await page.locator('#'+id).focus();
        await page.clock.fastForward(30);
        const measured=await page.evaluate(()=>{
          const box=document.querySelector('#toast').getBoundingClientRect();
          const targets=[document.activeElement,...document.querySelectorAll('#statusCancel,.winbtn')];
          return {visible:box.width>100 && box.top>=0 && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth,
            blocked:targets.filter(node=>{
              const r=node.getBoundingClientRect();
              return r.width>0 && r.right+4>box.left && r.left-4<box.right;
            }).map(node=>node.id||node.title)};
        });
        expect(measured,width+' '+id).toEqual({visible:true,blocked:[]});
      }
    }
  });
}
