'use strict';
// Run with Node's test runner and Playwright available on NODE_PATH.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const publicRoot=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));

test('network recovery branches preserve the keyboard reader’s place',async t=>{
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const relative=(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname).slice(1);
    const filename=path.resolve(publicRoot,relative);
    if(!filename.startsWith(publicRoot+path.sep)){res.writeHead(404).end();return;}
    try{
      const type={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml'}[path.extname(filename)]||'application/octet-stream';
      res.writeHead(200,{'Content-Type':type}).end(await fs.readFile(filename));
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
    const entry='http://127.0.0.1:'+server.address().port+'/help/';
    for(const [width,scripts] of [[320,true],[1280,true],[320,false]]) await t.test(
      'network recovery triage '+width+'px scripts='+scripts,async()=>{
        const p=await browser.newPage({viewport:{width,height:670},javaScriptEnabled:scripts,reducedMotion:'reduce'});
        const unexpected=[];
        await p.route('**/*',r=>{
          const req=r.request();
          if(req.method()==='GET'&&new URL(req.url()).origin===new URL(entry).origin)return r.continue();
          unexpected.push(req.method());return r.abort();
        });
        try{
          await p.goto(entry+'#network-recovery');
          const triage=p.locator('#network-recovery');
          assert.equal(await triage.count(),1);
          assert.match(await triage.innerText(),/不等于会话已恢复.*不等于权限仍然有效/s);
          assert.deepEqual(await triage.locator('a').evaluateAll(links=>links.map(a=>a.hash)),[
            '#login-service-unavailable','#directory-recovery','#stop-or-revoke'
          ]);
          assert.equal(await triage.locator('form,button,input').count(),0);
          await p.keyboard.press('Tab');
          for(const [i,[hash,parent]] of [
            ['#login-service-unavailable','#account-recovery'],['#directory-recovery','#directory-recovery'],
            ['#stop-or-revoke','#stop-or-revoke']
          ].entries()){
            const step=triage.locator('a[href="'+hash+'"]');
            assert.equal(await step.evaluate(el=>el===document.activeElement),true,'Tab should reach branch '+hash);
            await p.keyboard.press('Enter');
            await p.waitForURL(entry+hash,{timeout:1900});
            await p.waitForFunction(id=>document.activeElement.id===id,hash.slice(1),{timeout:1900});
            if(hash==='#directory-recovery'){
              const guide=p.locator('#directory-retry-platforms');
              assert.equal(await guide.count(),1,'there must be a way to identify the button on each platform');
              assert.deepEqual(await guide.locator('dt').allTextContents(),['Windows','Android','iPhone / iPad','网页']);
              for(const [j,pattern] of [/重试核对设备/,/重试加载更多设备.*回到登录页.*重新登录以查看设备/s,/重新核对设备/,/重试核对目录.*刷新目录/s].entries())
                assert.match(await guide.locator('dd').nth(j).innerText(),pattern);
              const rows=guide.locator('dd');
              assert.match(await rows.nth(0).innerText(),/核对下一页时.*核对编号.*暂不能打开画面.*等本次核对结束/);
              assert.match(await rows.nth(1).innerText(),/「停止等待下一页」.*保留.*「重试加载更多设备」/);
              assert.match(await rows.nth(2).innerText(),/「停止核对设备」.*「重新核对设备」/);
              assert.match(await rows.nth(3).innerText(),/「停止等待下一页」.*保留.*「下一页」/);

              assert.match(await p.locator('#directory-recovery').innerText(),/目录暂不显示.*不代表设备已删除或解绑/);
              assert.match(await rows.nth(0).innerText(),/未能核验下一页设备.*「刷新设备」.*第一页/);
              assert.match(await rows.nth(3).innerText(),/登录状态已失效.*「重新检查登录」/);
              assert.equal(await guide.locator('button,input,a,form').count(),0);
              const deviceId=p.locator('#directory-id-guide');
              assert.equal(await deviceId.count(),1,'directory help needs the real device ID controls');
              const idList=deviceId.locator('dl');
              assert.ok(await idList.isVisible());
              assert.deepEqual(await idList.locator('dt').allTextContents(),['Windows','Android','iPhone / iPad','网页']);
              const idNotes=idList.locator('dd');
              for(const [i,pattern] of [/核对或复制编号.*返回第一页/s,/只读查看结束.*原设备.*核对或复制编号/s,/为所有设备显示编号核对入口.*核对或复制编号/s,/核对或复制编号.*Tab.*返回第一页/s].entries())
                assert.match(await idNotes.nth(i).innerText(),pattern);
              assert.match(await deviceId.innerText(),/不要公开.*编号.*不代表设备在线或授权仍有效/s);
              assert.equal(await deviceId.locator('button,input,a,form').count(),0);

            }
            if(hash==='#stop-or-revoke'){
              const guide=p.locator('#view-retry-platforms');
              assert.equal(await guide.count(),1,'help must name each platform’s actual retry step');
              assert.match(await triage.locator('li').nth(2).innerText(),/始终没看到画面.*原画面已结束/);
              assert.match(await p.locator('#view-retry-note').innerText(),/没看到.*首帧.*已经.*画面.*不代表.*撤销/s);
              assert.deepEqual(await guide.locator('dt').allTextContents(),['Windows','Android','iPhone / iPad','网页']);
              const steps=guide.locator('dd');
              for(const [i,pattern] of [/「刷新设备」.*手动.*选/s,/「重新登录以查看设备」.*仍在设备列表.*手动.*选/s,/「重新核对设备列表」.*手动.*选/s,/手动.*选择原设备.*「重新检查登录」/s].entries())
                assert.match(await steps.nth(i).innerText(),pattern);
              assert.equal(await guide.locator('a,button,input,form').count(),0);
              const states=p.locator('#access-state-explainer');
              assert.equal(await states.count(),1,'permission help needs to distinguish session and device states');
              assert.deepEqual(await states.locator('dt').allTextContents(),['停止查看','当前授权失效','撤销访问权','设备解绑']);
              assert.match(await states.locator('dd').nth(1).innerText(),/旧画面不能继续.*重新核对设备/);
              assert.match(await states.locator('dd').nth(2).innerText(),/由设备拥有者.*正式客户端/);
              assert.match(await states.locator('dd').nth(3).innerText(),/停止查看、断网或目录暂不显示.*不能证明.*解绑/);
              assert.equal(await states.locator('form,a,button,input').count(),0);
            }
            await p.locator(parent).getByRole('link',{name:'返回网络排查',exact:true}).press('Enter',{timeout:1000});
            await p.waitForURL(u=>u.hash!==hash);
            assert.equal(await step.evaluate(el=>el===document.activeElement),true,'return must focus its exact branch '+hash);
            assert.equal(new URL(p.url()).hash,'#'+await step.getAttribute('id'));
            await p.waitForFunction(id=>{
              const bounds=document.getElementById(id).getBoundingClientRect();
              const header=document.querySelector('.site-head').getBoundingClientRect();
              return bounds.top>=Math.max(0,header.bottom)+4 && bounds.bottom<=innerHeight;
            },await step.getAttribute('id'),{timeout:1900});
            if(i===2 && scripts && width===320 && process.env.QF_NETWORK_SHOT)
              await p.screenshot({path:process.env.QF_NETWORK_SHOT});
            await p.keyboard.press('Tab');
            const next=await p.evaluate(()=>document.activeElement.getAttribute('href'));
            assert.equal(next,['#directory-recovery','#stop-or-revoke','/download/#before-uninstall'][i]);
          }
          if(scripts){
            const field=p.getByRole('searchbox',{name:'搜索常见问题'});
            await field.fill('断网恢复');
            const found=p.locator('#faq-topic-results').getByRole('link',{name:'断网恢复后分步排查',exact:true});
            assert.ok(await found.isVisible());
            assert.equal(await p.locator('#connection').isVisible(),false);
            await field.press('Enter');
            assert.ok(await found.evaluate(el=>el===document.activeElement));
            await p.keyboard.press('Enter');
            await p.waitForFunction(()=>document.activeElement.id==='network-recovery');
            await triage.locator('a[href="#directory-recovery"]').press('Enter');
            await p.waitForFunction(()=>document.activeElement.id==='directory-recovery');
            assert.equal(await field.inputValue(),'');
          }
          assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
          assert.deepEqual(unexpected,[]);
        }finally{await p.close();}
      });

  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
