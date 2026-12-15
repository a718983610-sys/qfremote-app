// Actual packaged pages with inert IPC fixtures. No Windows host, network or real device.
import { test, expect } from '@playwright/test';
import license from '../../../windows/license.js';

const base = new URL('../../../windows/', import.meta.url);
const device = { id:'pc', name:'示例电脑', online:true, status:'online' };
const list = rows => ({ ok:true, model:{ total:rows.length, onlineCount:rows.filter(x=>x.online).length, groups:[{name:'示例',devices:rows}] } });
const member = (fields={}) => {
  const me = license.parseMe({ok:true, username:'example', displayStatus:'正常', ...fields});
  return { ...me, remainText:license.licenseRemainText(me,Date.now()), entryMode:license.licenseEntryMode(me) };
};

test.beforeEach(async ({page}) => {
  await page.route('**/*',r=>r.request().url().startsWith(base.href) ? r.continue() : r.abort());
  await page.routeWebSocket('**/*', ws=>ws.close());
  await page.setViewportSize({width:360,height:510});
});
async function devices(page) {
  await page.addInitScript(first=>{
    let initial=true;
    window.queue=[];
    window.opened=[];
    window.qfDevices={
      onClear:fn=>{window.clearDevices=fn;},onReset:fn=>{window.resetDevices=fn;},onTheme:()=>{},
      onConnectState(){},
      list:()=>{ if (initial) {initial=false;return Promise.resolve(first);} return new Promise(resolve=>window.queue.push(resolve)); },
      open:(...args)=>window.opened.push(args)
    };
  },list([device]));
  await page.goto(new URL('devices.html',base).href);
  await page.locator('.row').click();
  await expect(page.locator('#actConnect')).toBeEnabled();
}
test('Windows: refresh immediately revokes stale device actions, including during exit motion',async({page})=>{
  await devices(page);
  await page.locator('#refreshBtn').click();
  const during=await page.evaluate(()=>{
    const buttons=[...document.querySelectorAll('.actions button')];
    buttons.forEach(b=>b.click());
    return { count:document.querySelector('#count').textContent, title:document.querySelector('#dName').textContent,
      disabled:buttons.every(b=>b.disabled),opened:window.opened };
  });
  expect(during).toEqual({count:'', title:'', disabled:true, opened:[]});
  await page.evaluate(()=>window.queue.shift()({ok:false}));
  await expect(page.locator('#retryBtn')).toBeVisible();
  await expect(page.locator('#stateTitle')).toHaveText('没能读取到设备列表');
  await page.locator('#retryBtn').click();
  await expect(page.locator('#refreshBtn')).toBeFocused();
  await page.evaluate(value=>window.queue.shift()(value),list([]));
  await expect(page.locator('#stateTitle')).toHaveText('未发现设备');
});
test('Windows: malformed/ambiguous replies cannot look empty or actionable; clear wins over late refresh',async({page})=>{
  await devices(page);
  for(const reply of [{ok:'true',model:list([]).model}, {ok:true,model:{}}, {ok:true,error:'failed',model:list([]).model},
      {ok:true,model:{...list([]).model,incomplete:true}}, list([device,device]),list([{...device,online:'false'}]),
      {ok:true,model:{...list([]).model,total:1}},list([{...device,status:'offline'}])]){
    await page.locator('#refreshBtn').click();
    await page.evaluate(v=>window.queue.shift()(v),reply);
    await expect(page.locator('#stateTitle')).toHaveText('没能读取到设备列表');
    await expect(page.locator('.row')).toHaveCount(0);
  }
  await page.locator('#refreshBtn').click();
  await page.evaluate(v=>{window.clearDevices(); window.queue.shift()(v);},list([device]));
  await expect(page.locator('#stateBox')).toBeHidden();
  await expect(page.locator('.row')).toHaveCount(0);
  await expect(page.locator('#actFiles')).toBeDisabled();
});
test('Windows: later refresh wins; offline row cannot inherit an online action',async({page})=>{
  await devices(page);
  await page.locator('#refreshBtn').click();
  await page.locator('#refreshBtn').click();
  await page.evaluate(([a,b])=>{window.queue.pop()(a);window.queue.shift()(b);},
    [list([{...device,online:false,status:'offline'}]),list([device])]);
  await expect(page.locator('.row.sel .st')).toHaveText('离线');
  await expect(page.locator('#actTerminal')).toBeDisabled();
  await expect(page.locator('#offNote')).toBeVisible();
});

async function about(page,initial,settings={enabled:true,askBeforeDownload:false}){
  await page.addInitScript(({initial,settings})=>{
    window.current=initial; window.settings=settings; window.writes=[];
    window.qfAbout={
      onTheme(){}, getAutoLaunch:async()=>false, onUpdateState(){},getUpdateState:async()=>({phase:'idle'}),onUpdateProgress(){},
      getLicense:async()=>window.current,
      getUpdateSettings:async()=>({installMode:'installed',settings:window.settings}),
      setUpdateSettings:patch=>{window.writes.push(patch);return new Promise(resolve=>{window.completeWrite=resolve;});}
    };
  },{initial,settings});
  await page.goto(new URL('about.html',base).href);
}
test('Windows: missing membership facts stay unknown; real zero, Pro and timed facts remain distinct',async({page})=>{
  await about(page,member({hasKey:true,keyLifecycle:'activated',keyPlan:'d7'}));
  for(const id of ['licRemain','licWeb','licSlots'])await expect(page.locator('#'+id)).toHaveText('—');
  const reload=async fields=>{
    await page.evaluate(next=>{window.current=next;},member(fields));
    await page.locator('#licRefresh').click();
  };
  await reload({slots:{pc:0,mobile:2,pcMax:2,mobileMax:2},webEnabled:false});
  await expect(page.locator('#licSlots')).toHaveText('电脑 0 / 2 · 移动设备 2 / 2');
  await expect(page.locator('#licWeb')).toHaveText('未开通');
  await reload({slots:{pcUsed:7,mobileUsed:0,pcMax:null,mobileMax:null},entitlement:{proActive:true},webEnabled:false});
  await expect(page.locator('#licSlots')).toHaveText('电脑 7 / 不限 · 移动设备 0 / 不限');
  await expect(page.locator('#licWeb')).toContainText('待核实');
  await reload({slots:{pc:-1,pcMax:2,mobile:3,mobileUsed:2,mobileMax:2},webEnabled:'yes',keyExpiresMs:1e20});
  for(const id of ['licWeb','licSlots','licExpire','licRemain'])await expect(page.locator('#'+id)).toHaveText('—');
  await reload({hasKey:true,keyPlan:'permanent',keyLifecycle:'activated',webEnabled:true});
  await expect(page.locator('#licRemain')).toHaveText('长期有效');
  await expect(page.locator('#licWeb')).toHaveText('已开通');
  await page.evaluate(()=>{window.qfAbout.getLicense=()=>new Promise(resolve=>{window.finishLicense=resolve;});});
  await page.locator('#licRefresh').click();
  await expect(page.locator('#licWeb')).toHaveText('—');
  await page.evaluate(()=>window.finishLicense(null));
  await expect(page.locator('#licErr')).toBeVisible();
  await expect(page.locator('#licRemain')).toHaveText('—');
});
test('Windows: preference change waits for both the IPC reply and a separate readback',async({page})=>{
  await about(page,null);
  const auto=page.locator('#updAutoChk'), ask=page.locator('#updAskChk');
  await expect(auto).toBeChecked();
  await ask.click();
  await expect(auto).toBeDisabled();
  await expect(ask).toBeDisabled();
  expect(await page.evaluate(()=>window.writes)).toEqual([{askBeforeDownload:true}]);
  await page.evaluate(()=>window.completeWrite({enabled:true,askBeforeDownload:true}));
  await expect(ask).not.toBeChecked();
  await expect(page.locator('#updSettingsStatus')).toContainText('未确认');
  await ask.click();
  await page.evaluate(()=>{window.settings.askBeforeDownload=true;window.completeWrite(window.settings);});
  await expect(ask).toBeEnabled(); await expect(ask).toBeChecked();
  await expect(page.locator('#updSettingsStatus')).toContainText('已核对');
  await page.evaluate(()=>{window.qfAbout.setUpdateSettings=async()=>{throw new Error('failed');};});
  await auto.click();
  await expect(auto).toBeChecked();
  await expect(page.locator('#updSettingsStatus')).toContainText('未确认');
});
test('Windows: unavailable update settings are indeterminate, retry is read-only',async({page})=>{
  await about(page,null,{enabled:'false'});
  const auto=page.locator('#updAutoChk');
  await expect(auto).toBeDisabled();
  await expect(auto).toHaveJSProperty('indeterminate',true);
  await expect(page.locator('#updAskChk')).toBeDisabled();
  await page.evaluate(()=>{window.settings={enabled:false,askBeforeDownload:true};});
  await page.locator('#updSettingsRetry').click();
  await expect(auto).toBeEnabled(); await expect(auto).not.toBeChecked();
  await expect(page.locator('#updAskChk')).toBeChecked();
  expect(await page.evaluate(()=>window.writes)).toEqual([]);
});

test('Windows: unsupported settings are read-only; a rejected read cannot restore stale values',async({page})=>{
  await about(page,null);
  const auto=page.locator('#updAutoChk');
  await expect(auto).toBeChecked();
  await page.evaluate(()=>{window.qfAbout.getUpdateSettings=async()=>({ok:false,settings:window.settings});});
  await auto.click();
  await page.evaluate(()=>window.completeWrite({enabled:false,askBeforeDownload:false}));
  await expect(auto).toHaveJSProperty('indeterminate',true);
  await expect(page.locator('#updSettingsRetry')).toBeVisible();
  await page.evaluate(()=>{
    delete window.qfAbout.setUpdateSettings;
    window.qfAbout.getUpdateSettings=async()=>({settings:window.settings});
  });
  await page.locator('#updSettingsRetry').click();
  await expect(auto).toBeDisabled(); await expect(auto).toBeChecked();
  await expect(page.locator('#updSettingsStatus')).toContainText('未接入');
  await expect(page.locator('#updMode')).toHaveText('—');
  expect(await page.evaluate(()=>window.writes)).toEqual([{enabled:false}]);
});

test('Windows: a hung settings read expires, a late result cannot overwrite the user retry',async({page})=>{
  await page.clock.install();
  await about(page,null);
  const auto=page.locator('#updAutoChk');
  await expect(auto).toBeChecked();
  await page.evaluate(()=>{
    window.qfAbout.getUpdateSettings=()=>new Promise(resolve=>{window.lateRead=resolve;});
  });
  await auto.click();
  await page.evaluate(()=>window.completeWrite({enabled:false,askBeforeDownload:false}));
  await page.clock.fastForward(8500);
  await expect(page.locator('#updSettingsRetry')).toBeVisible();
  await page.evaluate(()=>{window.qfAbout.getUpdateSettings=async()=>({settings:window.settings});});
  await page.locator('#updSettingsRetry').click();
  await page.evaluate(()=>window.lateRead({settings:{enabled:false,askBeforeDownload:false}}));
  await expect(auto).toBeEnabled(); await expect(auto).toBeChecked();
  expect(await page.evaluate(()=>window.writes)).toEqual([{enabled:false}]);
});
