'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QF_WINDOWS_ROOT||path.join(__dirname,'..'));
const origin='https://renderer-compatibility.invalid';
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.png':'image/png'};

test('an installed Windows client offers keyboard-accessible help when directory verification fails',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  for(const mode of ['unavailable','rejected','verified-empty','network-help','network-moved','network-reading','network-shortcut'])
    await t.test(mode,async()=>{
      const p=await browser.newPage({viewport:{width:mode==='network-reading'?320:420,height:480}});
      p.setDefaultTimeout(1800);
      const faults=[],external=[];
      p.on('pageerror',e=>faults.push(e.message));
      await p.addInitScript(mode=>{
        let online=true;
        Object.defineProperty(navigator,'onLine',{get:()=>online,configurable:true});
        window.reviewNetwork=value=>{
          online=value;
          window.dispatchEvent(new Event(value?'online':'offline'));
        };
        const seen=window.calls={list:0,stop:0,view:0};
        window.qfrProduct={
          list:async()=>{
            seen.list++;
            if(mode==='verified-empty')return {state:'directory',more:false,devices:[]};
            if(seen.list<3){
              if(mode==='rejected')throw Error('fixture IPC unavailable');
              return {state:'unavailable'};
            }
            return {state:'directory',more:false,devices:[{id:'DEMO-1',name:'演示电脑',platform:'Windows',slot:'demo',available:true,online:true,busy:false}]};
          },
          pull:async()=>({state:'ended'}),
          stop:async()=>{seen.stop++;return {state:'stopped'};},
          view:async()=>{seen.view++;return {state:'unavailable'};},
          onReset:()=>{},
        };
      },mode);
      await p.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(u.origin!==origin||req.method()!=='GET'){external.push(u.pathname);return route.abort();}
        const f=path.resolve(root,'.'+u.pathname);
        if(!f.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({body:await fs.readFile(f),contentType:types[path.extname(f)]});}
        catch{return route.fulfill({status:404,body:''});}
      });
      try{
        await p.goto(origin+'/product-desktop.html');
        assert.deepEqual(faults,[],'missing or failed bridge registration must not crash the renderer');
        const refresh=p.locator('#refresh'), address=p.locator('#bridge-help-url');
        const status=p.locator('#status');
        const directory=p.getByRole('region',{name:'设备服务状态｜尚未接入',exact:true});
        assert.equal(await directory.count(),1);
        assert.equal(await status.getAttribute('aria-describedby'),'detail');
        if(mode==='verified-empty'){
          await status.getByText('暂无可查看的设备',{exact:true}).waitFor();
          assert.equal(await address.isVisible(),false);
          assert.equal(await refresh.textContent(),'重新核对设备');
          assert.equal(await refresh.getAttribute('aria-describedby'),'detail');
          assert.match(await p.locator('#detail').textContent(),/已在电脑端登记.*同一账号.*重新核对设备.*不会绑定.*开启连接/);
          const before=await p.evaluate(()=>({...window.calls}));
          await refresh.press('Enter');
          await p.waitForFunction(n=>window.calls.list===n+1,before.list);
          await status.getByText('暂无可查看的设备',{exact:true}).waitFor();
          assert.deepEqual(await p.evaluate(()=>window.calls),{...before,list:before.list+1});
          const first=p.locator('#first-device-help');
          assert.equal(await first.isVisible(),true);
          assert.match(await first.innerText(),/自助登记暂未开放.*开放后.*不需要站长审批/s);
          assert.equal(await first.locator('form').count(),0);
          const support=p.locator('#official-feedback');
          assert.equal(await support.locator('summary').isVisible(),true);
          await support.locator('summary').press('Enter');
          assert.match(await support.innerText(),/反馈表单暂未开放/);
          assert.match(await support.innerText(),/遮住账号、设备编号和远程画面.*另存处理后的副本.*重新打开.*不要发送原图/s);
          assert.match(await support.innerText(),/无法确认截图已脱敏时，改用文字描述，不附图。/);
          const input=support.getByRole('textbox',{name:'官方反馈说明地址'});
          assert.equal(await input.inputValue(),'https://qfremote.top/help/#contact');
          assert.equal(await input.evaluate(el=>el.readOnly),true);
          await input.focus();
          assert.equal(await input.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await input.inputValue());
          assert.equal(await support.locator('form,a[href^="mailto:"]').count(),0);
          const entitlement=support.getByRole('textbox',{name:'官方权益与到期说明地址'});
          assert.equal(await entitlement.inputValue({timeout:1200}),'https://qfremote.top/help/#expiry-next-steps');
          assert.equal(await entitlement.evaluate(el=>el.readOnly),true);
          assert.match(await support.innerText(),/不代表.*已过期/);
        }else{
          await status.getByText('暂时无法核验账号与设备',{exact:true}).waitFor();
          assert.equal(await p.locator('#first-device-help').isVisible(),false,'unconfirmed is not an empty account');
          assert.equal(await refresh.textContent(),'重试核对设备');
          assert.equal(await refresh.getAttribute('aria-describedby'),'detail');
          assert.match(await p.locator('#detail').textContent(),/未显示设备列表.*“重试核对设备”/);
          assert.match(await p.locator('#detail').textContent(),/设备暂不显示，不代表已被删除或解绑/);
          assert.doesNotMatch(await p.locator('#detail').textContent(),/账号服务可用后/);
          assert.equal(await address.isVisible(),true,'an installed client with unverified directory needs a help route');
          assert.equal(await address.inputValue(),'https://qfremote.top/help/#contact');
          await p.keyboard.press('Tab');
          assert.equal(await refresh.evaluate(el=>el===document.activeElement),true);
          await p.keyboard.press('Tab');
          assert.equal(await address.evaluate(el=>el===document.activeElement),true);
          await p.keyboard.press('Control+a');
          assert.equal(await address.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),await address.inputValue());
          if(mode.startsWith('network')){
            await p.evaluate(()=>window.reviewNetwork(false));
            assert.equal(await address.isVisible(),false);
            assert.equal(await refresh.isDisabled(),true);
            await p.waitForFunction(()=>document.activeElement.id==='status');
            const offlineGuide=p.getByRole('link',{name:'查看断网恢复排查说明',exact:true});
            assert.equal(await offlineGuide.count(),1,'offline users need a direct guide beside the status');
            assert.ok((await offlineGuide.boundingBox()).height>=44);
            const note=p.locator('#network-recovery-note');
            if(mode==='network-reading' || mode==='network-shortcut'){
              await p.keyboard.press('Tab');
              assert.ok(await offlineGuide.evaluate(el=>el===document.activeElement));
            }
            if(mode==='network-reading'){
              await p.keyboard.press('Enter');
              await p.waitForURL(u=>u.hash==='#network-recovery-note');
              assert.ok(await note.evaluate(el=>el===document.activeElement));
              assert.ok((await note.boundingBox()).y>=4,'leave space for the help focus outline');
              assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);

              assert.match(await note.innerText(),/本机重新联网不代表旧画面已恢复/);
              assert.equal(await p.locator('#network-recovery-url').inputValue(),'https://qfremote.top/help/#network-recovery');
              if(process.env.QF_OFFLINE_GUIDE_SHOT)await p.screenshot({path:process.env.QF_OFFLINE_GUIDE_SHOT});
            }
            const heading=p.locator('h1');
            if(mode==='network-moved')await heading.evaluate(el=>{el.tabIndex=-1;el.focus();});
            await p.evaluate(()=>window.reviewNetwork(true));
            await status.getByText('网络已恢复',{exact:true}).waitFor();
            assert.equal(await offlineGuide.count(),0,'the offline shortcut is removed after recovery');
            const target=mode==='network-moved'?heading:mode==='network-reading'?note:refresh;
            assert.equal(await target.evaluate(el=>el===document.activeElement),true,
              'recover focus from hidden help without taking focus back from other controls');
            assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,stop:1,view:0});
            if(mode==='network-reading'){
              const back=p.getByRole('link',{name:'回到设备核对状态',exact:true});
              assert.equal(await back.count(),1,'network help needs a return to the directory');
              assert.ok((await back.boundingBox()).height>=44);
              await back.press('Enter');
              await p.waitForURL(u=>u.hash==='#status');
              assert.ok(await status.evaluate(el=>el===document.activeElement));
              assert.deepEqual(await p.evaluate(()=>window.calls),{list:1,stop:1,view:0});
              await p.keyboard.press('Shift+Tab');
              assert.ok(await refresh.evaluate(el=>el===document.activeElement));
            }
            if(mode==='network-moved')await refresh.focus();
          }else{
            await p.keyboard.press('Shift+Tab');
          }
          await p.keyboard.press('Enter');
          await p.waitForFunction(()=>window.calls.list===2&&!document.querySelector('#refresh').disabled);
          assert.equal(await address.isVisible(),true);
          assert.equal(await refresh.evaluate(el=>el===document.activeElement),true);
          assert.equal(await refresh.textContent(),'重试核对设备');
          assert.equal(await refresh.getAttribute('aria-describedby'),'detail');
          assert.equal(await directory.count(),1,'lookup failure must not rename the landmark');
          if(process.env.QF_DIR_HELP_SHOT && mode==='unavailable')await p.screenshot({path:process.env.QF_DIR_HELP_SHOT});
          await p.keyboard.press('Enter');
          await p.getByRole('button',{name:/只读查看 演示电脑/}).waitFor();
          assert.equal(await address.isVisible(),false,'successful verification must hide the outage help');
          assert.equal(await refresh.textContent(),'刷新本页');
          assert.equal(await refresh.getAttribute('aria-describedby'),null);
        }
        assert.equal(await p.locator('canvas').isVisible(),false);
        assert.deepEqual(await p.evaluate(()=>window.calls),{list:mode==='verified-empty'?2:3,stop:mode.startsWith('network')?1:0,view:0});
        assert.deepEqual(faults,[]);
        assert.deepEqual(external,[]);
      }finally{await p.close();}
    });
});
