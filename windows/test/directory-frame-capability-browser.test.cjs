'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://renderer-review.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('an older Windows bridge lists verified devices without offering unsupported viewing',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const scenario of ['older','complete','verified-empty','older-mixed','complete-mixed']) await t.test(scenario,async()=>{
    const mixed=scenario.endsWith('-mixed');
    const legacy=scenario.startsWith('older');
    const p=await browser.newPage({viewport:{width:mixed?320:420,height:680}});
    p.setDefaultTimeout(2600);
    await p.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin!==origin||req.method()!=='GET')return route.abort();
      const f=path.resolve(root,'.'+u.pathname);
      if(!f.startsWith(root+path.sep))return route.abort();
      try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
      catch{return route.fulfill({status:404,body:''});}
    });
    await p.addInitScript(scenario=>{
      window.calls={list:0,view:0,stop:0};
      window.qfrProduct={
        onReset:()=>{},
        list:async()=>{
          window.calls.list++;
          const device={name:'演示电脑',id:'DEMO-01',slot:'demo',platform:'Windows',available:true,online:true,busy:false};
          const devices=scenario==='verified-empty'?[]:[device];
          if(scenario.endsWith('-mixed'))devices.push(
            {...device,name:'离线夹具',id:'DEMO-02',slot:'offline',online:false},
            {...device,name:'忙碌夹具',id:'DEMO-03',slot:'busy',busy:true},
            {...device,name:'未开放夹具',id:'DEMO-04',slot:'unavailable',available:false},
          );
          return {state:'directory',more:false,devices};
        },
        view:async()=>{window.calls.view++;return {state:'unavailable'};},
        stop:async()=>{window.calls.stop++;return {state:'stopped'};},
      };
      if(scenario.startsWith('complete'))window.qfrProduct.pull=async()=>({state:'ended'});
    },scenario);
    try {
      await p.goto(origin+'/product-desktop.html');
      const refresh=p.locator('#refresh');
      const status=p.locator('#status');
      const version=p.getByRole('textbox',{name:'Windows 官网版本地址'});
      const button=p.getByRole('button',{name:/只读查看 演示电脑/});
      await p.waitForFunction(()=>!document.querySelector('#refresh').disabled);
      const count=p.locator('#directory-page-count');
      assert.match(await count.innerText(),new RegExp('本页已核对 '+(scenario==='verified-empty'?0:mixed?4:1)+' 台.*不是账号设备总数，也不代表套餐名额'));
      if(mixed){
        const states=[
          ['离线夹具','离线','设备联网后，点“刷新设备”重新核对。'],
          ['忙碌夹具','使用中','等设备空闲后，点“刷新设备”重新核对。'],
          ['未开放夹具','只读查看未开放','当前未开放只读查看。如需查看，请向设备管理者确认。'],
        ];
        for(const [name,statusLabel,hint] of states) {
          const row=p.locator('#devices li').filter({hasText:name});
          const action=row.getByRole('button',{name:new RegExp('只读查看 '+name)});
          assert.equal(await row.locator('.state').innerText(),statusLabel);
          assert.equal(await action.isDisabled(),true);
          assert.equal(await row.locator('.directory-action-hint').innerText(),
            legacy?hint+' 当前版本也不能连续显示远程画面，请查看上方 Windows 官网版本地址。':hint);
          const described=(await action.getAttribute('aria-describedby')).split(' ');
          assert.deepEqual(described,[await row.locator('.state').getAttribute('id'),
            await row.locator('.directory-action-hint').getAttribute('id')]);
        }
        if(legacy){
          assert.match(await p.locator('#detail').innerText(),/核对设备状态不等于可以开启查看/);
          assert.equal(await p.locator('#devices li').filter({hasText:'演示电脑'}).locator('.directory-action-hint').innerText(),
            '当前版本不能连续显示远程画面，请查看上方 Windows 官网版本地址。');
        }
        assert.equal(await button.isEnabled(),!legacy);
        assert.equal(await version.isVisible(),legacy);
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      }else if(scenario==='verified-empty'){
        assert.equal(await button.count(),0);
        assert.equal(await version.isVisible(),false);
        assert.match(await status.innerText(),/暂无可查看的设备/);
      }else if(scenario==='complete'){
        assert.equal(await button.isEnabled(),true);
        assert.equal(await version.isVisible(),false);
      }else{
        assert.equal(await p.getByText('演示电脑',{exact:true}).isVisible(),true);
        assert.equal(await button.isDisabled(),true,'client offers viewing without a continuous-frame interface');
        assert.match(await p.locator('#detail').innerText(),/不能连续显示远程画面/);
        assert.equal(await version.isVisible(),true);
        assert.equal(await version.inputValue(),'https://qfremote.top/download/#windows');
        await p.keyboard.press('Tab');
        assert.equal(await refresh.evaluate(el=>el===document.activeElement),true);
        await p.keyboard.press('Tab');
        assert.equal(await version.evaluate(el=>el===document.activeElement),true);
        await p.keyboard.press('Shift+Tab');
        await p.keyboard.press('Enter');
        await button.waitFor();
        assert.equal(await button.isDisabled(),true);
      }
      assert.equal(await p.locator('canvas').isVisible(),false);
      assert.deepEqual(await p.evaluate(()=>window.calls),{list:scenario==='older'?2:1,view:0,stop:0});
    }finally{await p.close();}
  });
});
