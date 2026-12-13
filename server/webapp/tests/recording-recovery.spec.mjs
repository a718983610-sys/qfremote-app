// Hit the actual #files entry, with isolated network and no remote session.
import {test, expect} from '@playwright/test';
import {statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://replay.invalid';
const record = {sessionId:'rec-fixture',deviceId:'fixture-device',tier:'balanced',startedAt:1200,bytes:24};
const index = {ok:true,index:{sessionId:record.sessionId,index:[]}};
const trace = [{at:1000,type:'session-start'},{at:5000,type:'input',kind:'mouse',x:23,y:45}].map(x=>JSON.stringify(x)).join('\n')+'\n';

async function fileScreen(page,opt={}) {
  const calls = [];
  await page.routeWebSocket('**/*',s=>s.close());
  await page.addInitScript(()=>{
    localStorage.setItem('qf-console-cache',JSON.stringify({user:'fixture',displayName:'fixture'}));
  });
  await page.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin)return r.abort();
    const p=u.pathname;
    if(p==='/license/api/me')return r.fulfill({json:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if(p==='/home/api/stats')return r.fulfill({json:{ok:true,displayName:'fixture',devices:[]}});
    if(p==='/lock/devices')return r.fulfill({json:{ok:true,devices:[]}});
    if(p==='/license/api/files/sent')return opt.sent?.(r)??r.fulfill({json:{ok:true,files:[]}});
    if(p==='/license/api/files/inbox')return r.fulfill({json:{ok:true,files:[]}});
    if(p==='/license/api/files/audit')return r.fulfill({json:{ok:true,audit:[]}});
    if(p==='/license/api/recordings')return opt.list?.(r)??r.fulfill({json:{ok:true,recordings:[record]}});
    if(p.includes('/recordings/rec-fixture/')){
      calls.push(p.split('/').at(-1));
      if(p.endsWith('/index'))return opt.index?.(r)??r.fulfill({json:index});
      if(p.endsWith('/download'))return opt.body?.(r)??r.fulfill({contentType:'application/octet-stream',body:trace});
    }
    const f=path.resolve(root,p==='/'?'index.html':'.'+p);
    if(f.startsWith(root)&&statSync(f,{throwIfNoEntry:false})?.isFile())return r.fulfill({path:f});
    return r.fulfill({status:404,json:{ok:false}});
  });
  await page.goto(origin+'/#files');
  await expect(page.getByRole('heading',{name:'我的文件'})).toBeVisible();
  return {calls, open:page.locator('#recList').getByRole('button',{name:'播放'}), status: page.locator('#recStatus')};
}

test('录像列表非 2xx、空值不冒充空列表，重试成功才显示暂无',async({page})=>{
  let state=0;
  await fileScreen(page,{list:r=>state===0?r.fulfill({status:500,json:{ok:true,recordings:[]}})
    :state===1?r.fulfill({json:{ok:true,recordings:[null]}}):r.fulfill({json:{ok:true,recordings:[]}})});
  const list=page.locator('#recList');
  await expect(list).toContainText('录像列表暂时不可用');
  await expect(list).not.toContainText('暂无录像');
  state=1;
  await list.getByRole('button',{name:'重试'}).click();
  await expect(list).toContainText('录像列表暂时不可用');
  state=2;
  await list.getByRole('button',{name:'重试'}).click();
  await expect(list).toContainText('暂无录像');
});

test('发出记录遇到非 2xx 和畸形结果时保留重试，不误报为空',async({page})=>{
  let state=0;
  await fileScreen(page,{sent:r=>state===0?r.fulfill({status:502,json:{ok:true,files:[]}})
    :state===1?r.fulfill({json:{ok:true,files:[null]}}):r.fulfill({json:{ok:true,files:[]}})});
  const list=page.locator('#sentList');
  await expect(list).toContainText('发出记录暂时不可用');
  state=1;
  await list.getByRole('button',{name:'重试'}).click();
  await expect(list).toContainText('发出记录暂时不可用');
  state=2;
  await list.getByRole('button',{name:'重试'}).click();
  await expect(list).toContainText('暂无发出记录');
});

test('索引暂时不可用可重试，成功取得正文才可播放',async({page})=>{
  let n=0;
  const f=await fileScreen(page,{index:r=>++n===1?r.fulfill({status:503,json:index}):r.fulfill({json:index})});
  await f.open.click();
  await expect(f.status).toHaveText('录像暂时无法读取。');
  await expect(page.locator('#recPlayBtn')).toBeDisabled();
  expect(f.calls).toEqual(['index']);
  await page.getByRole('button',{name:'重试读取录像'}).click();
  await expect(f.status).toContainText('2 个可回放事件');
  await expect(page.locator('#recPlayBtn')).toBeEnabled();
  expect(f.calls).toEqual(['index','index','download']);
});

for(const status of [403,404]){
  test(`${status}: 权限与缺失用同一提示，不继续读取正文`,async({page})=>{
    const f=await fileScreen(page,{index:r=>r.fulfill({status,json:index})});
    await f.open.click();
    await expect(f.status).toHaveText('录像不存在或无权限查看。');
    await expect(page.getByRole('button',{name:'重试读取录像'})).toHaveCount(0);
    await expect(page.locator('#recPlayBtn')).toBeDisabled();
    expect(f.calls).toEqual(['index']);
  });
}

test('错误归属的索引不会打开录像正文',async({page})=>{
  const f=await fileScreen(page,{index:r=>r.fulfill({json:{ok:true,index:{sessionId:'rec-other',index:[]}}})});
  await f.open.click();
  await expect(f.status).toHaveText('录像暂时无法读取。');
  expect(f.calls).toEqual(['index']);
});

test('离页时关闭索引读取，旧结果不触发下载',async({page})=>{
  let release,entered;
  const started = new Promise(done=>{entered=done;});
  const ready=new Promise(done=>{release=done;});
  const f=await fileScreen(page,{index:async r=>{
    entered(); await ready; await r.fulfill({json:index}).catch(()=>{});
  }});
  try{
    await f.open.click();
    await started;
    await page.evaluate(()=>navigate('home'));
    await expect(page.locator('#recPlayer')).toHaveCount(0);
  }finally{release();}
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  expect(f.calls).toEqual(['index']);
});

test('关闭回放释放播放定时器并把焦点还给打开按钮',async({page})=>{
  const f=await fileScreen(page);
  await page.evaluate(()=>{
    const original=QFRecPlayer;
    QFRecPlayer=o=>{window.testPlayer=original(o);return window.testPlayer;};
  });
  await f.open.click();
  await page.locator('#recPlayBtn').click();
  expect(await page.evaluate(()=>window.testPlayer.playing)).toBe(true);
  await page.getByRole('button',{name:'关闭回放'}).click();
  await expect(page.locator('#recPlayer')).toBeHidden();
  await expect(f.open).toBeFocused();
  expect(await page.evaluate(()=>[window.testPlayer.playing,window.testPlayer.timer])).toEqual([false,null]);
});
