'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(process.env.QFR_SITE_ROOT||path.join(__dirname,'..'));

test('actual official tab groups',async t=>{
  const server=http.createServer(async(req,res)=>{
    const u=new URL(req.url,'http://localhost');
    const file=path.resolve(root,'.'+u.pathname+(u.pathname.endsWith('/')?'index.html':''));
    if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
    try{
      const type={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml'}[path.extname(file)]||'application/octet-stream';
      let content=await fs.readFile(file);
      if(u.searchParams.has('reordered')){
        let html=content.toString();
        const segment=html.match(/(<div aria-labelledby="install-platform-tab-0"[\s\S]*?(?=<div aria-labelledby="install-platform-tab-1"))(<div aria-labelledby="install-platform-tab-1"[\s\S]*?)(?=<\/div><\/section>)/);
        if(!segment)throw new Error('actual panel layout not found');
        html=html.replace(segment[0],segment[2]+segment[1]);
        content=Buffer.from(html);
      }else if(u.searchParams.has('incomplete')){
        content=Buffer.from(content.toString().replace('aria-controls="install-platform-panel-1"','aria-controls="missing-panel-fixture"'));
      }
      res.writeHead(200,{'Content-Type':type}).end(content);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  const entry='http://127.0.0.1:'+server.address().port;
  try{
    browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM||undefined,args:['--no-sandbox']});
    const each=async(name,fn,options={})=>await t.test(name,async()=>{
      const p=await browser.newPage(options);
      p.setDefaultTimeout(2600);
      // No external destinations are opened by a fixture.
      if(options.javaScriptEnabled!==false)await p.route('**/*',r=>r.request().url().startsWith(entry+'/')?r.continue():r.abort());
      try{await fn(p);}finally{await p.close();}
    });
    await each('JS off: all three guide areas retain labelled content and no dead tabs',async p=>{
      for(const [url,count] of [['/',3],['/download/',2],['/3.0/',4]]){
        await p.goto(entry+url);
        const group=p.locator('[data-tabs]');
        assert.equal(await group.locator('[data-panel]:visible').count(),count);
        assert.equal(await group.getByRole('tab').count(),0);
        const labels=await group.locator('[data-panel]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
        assert.ok(labels.every(Boolean));
      }
    },{javaScriptEnabled:false});
    for(const [start,js] of [['/',true],['/pricing/',false]]) await each(start+' trial users can reach eligible client choices without opening a console or installer',async p=>{
      await p.goto(entry+start);
      const startLinks=p.locator(start==='/'?'.decision-panel':'.trial-note');
      const trial=startLinks.getByRole('link',{name:'选择试用客户端',exact:true});
      assert.equal(await trial.count(),1);
      await trial.press('Enter');
      await p.waitForURL('**/download/#trial-clients');
      const choice=p.getByRole('region',{name:'先选择试用客户端'});
      assert.match(await choice.innerText(),/仅限 Windows 和 Android/);
      assert.match(await choice.innerText(),/免费试用不含网页版远程控制/);
      const platforms=choice.getByRole('navigation',{name:'按平台选择'});
      assert.deepEqual(await platforms.getByRole('link').evaluateAll(els=>els.map(el=>el.getAttribute('href'))),['#windows','#android']);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'trial-clients');
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
      if(start==='/'&&process.env.QF_TRIAL_SHOT) await choice.screenshot({path:process.env.QF_TRIAL_SHOT});
      await p.keyboard.press('Tab');
      assert.equal(await platforms.getByRole('link',{name:'Windows',exact:true}).evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Tab');
      await p.keyboard.press('Enter');
      await p.waitForURL('**/download/#android');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'android');
      await p.goto(entry+'/download/#trial-clients');
      const existing=choice.getByRole('link',{name:'已安装？先看本平台更新与排查',exact:true});
      assert.equal(await existing.count(),1,'already-installed visitors need a route that does not imply reinstalling');
      assert.match(await choice.innerText(),/已安装过.*不必先卸载/);
      assert.ok((await existing.boundingBox()).height>=44);
      for(let i=0;i<3;i++)await p.keyboard.press('Tab');
      assert.ok(await existing.evaluate(el=>el===document.activeElement));
      await p.keyboard.press('Enter');
      await p.waitForURL('**/download/#upgrade-platforms');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'upgrade-platforms');
      const repairs=p.locator('#upgrade-platforms');
      assert.equal(await repairs.getByRole('link').count(),4);
      await p.keyboard.press('Tab');
      assert.ok(await repairs.getByRole('link',{name:'Windows',exact:true}).evaluate(el=>el===document.activeElement));
    },{viewport:{width:320,height:650},javaScriptEnabled:js,reducedMotion:'reduce'});
    await each('the seven public pages have unique IDs and reachable internal fragment links without scripts',async p=>{
      const documents=new Map();
      // /invite/ is a real public page linked from the home page (campaign
      // closes itself at its deadline), so it belongs in this link audit.
      for(const route of ['/','/features/','/pricing/','/download/','/changelog/','/help/','/3.0/','/invite/']){
        const response=await p.goto(entry+route);
        assert.equal(response.status(),200,route);
        const ids=await p.locator('[id]').evaluateAll(elements=>elements.map(el=>el.id));
        assert.equal(ids.length,new Set(ids).size,route+' has duplicate IDs');
        const links=await p.locator('a[href]').evaluateAll(elements=>elements.map(el=>el.getAttribute('href')));
        documents.set(route,{ids:new Set(ids),links});
      }
      for(const [route,{links}] of documents)for(const href of links){
        const target=new URL(href,'https://qfremote.top'+route);
        if(target.origin!=='https://qfremote.top')continue;
        assert.ok(documents.has(target.pathname),route+' → '+href+' has no public page');
        if(target.hash)assert.ok(documents.get(target.pathname).ids.has(decodeURIComponent(target.hash.slice(1))),
          route+' → '+href+' has no matching ID');
      }
    },{javaScriptEnabled:false});
    for(const [width,js] of [[320,true],[1280,false]])
      await each('home comparison cards land on the exact ordinary plan '+width+'px JS='+js,async p=>{
        const plans=[['1 天','2','plan-1-day',/登录后购买/],['7 天','6','plan-7-days',/登录后购买/],['30 天','9.9','plan-30-days',/登录后购买/],['已下架','18','plan-lifetime',/不能新购|已下架/]];
        for(const [label,price,id,buy] of plans){
          await p.goto(entry+'/');
          const cards=p.locator('.mini-prices');
          const link=cards.getByRole('link',{name:new RegExp('^'+label+'\\s*¥'+price.replace('.','\\.')+'$')});
          assert.equal(await link.getAttribute('href'),'/pricing/#'+id);
          await link.press('Enter');
          await p.waitForURL('**/pricing/#'+id);
          const title=p.locator('#'+id);
          assert.equal(await title.textContent(),label);
          assert.equal(await p.evaluate(()=>document.activeElement.id),id);
          assert.equal(await title.locator('..').locator('.price').innerText(),'¥'+price);
          await p.keyboard.press('Tab');
          const purchase=title.locator('..').getByRole('link',{name:buy});
          assert.equal(await purchase.evaluate(el=>el===document.activeElement),true);
          assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          if(id==='plan-7-days'&&js&&process.env.QF_PLAN_SHOT)
            await purchase.evaluate(el=>el.closest('.plan').scrollIntoView({block:'center',behavior:'instant'})).then(()=>p.screenshot({path:process.env.QF_PLAN_SHOT}));
        }
      },{viewport:{width,height:700},javaScriptEnabled:js,reducedMotion:'reduce'});
    for(const [width,js] of [[320,true],[1280,false]]) await each('buyer can review web eligibility and return without leaving public pricing '+width,async p=>{
      await p.goto(entry+'/pricing/');
      const purchaseLink=p.getByRole('link',{name:'购买流程',exact:true});
      await purchaseLink.press('Enter');
      await p.waitForURL('**/pricing/#pricing-purchase');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'pricing-purchase');
      const region=p.getByRole('region',{name:'从选择到激活，步骤清楚。'});
      assert.match(await region.innerText(),/官网不收款.*控制台.*重新确认/);
      const rules=region.getByRole('link',{name:'查看网页版开通条件',exact:true});
      assert.equal(await rules.count(),1);
      assert.ok((await rules.boundingBox()).height>=44);
      assert.equal(await region.getByRole('link',{name:'登录控制台，购买密钥'}).getAttribute('href'),'https://app.qfremote.top');
      await rules.press('Enter');
      await p.waitForURL('**/pricing/#pricing-web-eligibility');
      const answer=p.locator('#pricing-web-eligibility');
      assert.equal(await answer.isVisible(),true);
      assert.match(await answer.innerText(),/真实付费购买并具有有效授权/);
      assert.equal(await p.evaluate(()=>document.activeElement.id),'pricing-web-eligibility');
      await p.keyboard.press('Tab');
      const back=p.getByRole('link',{name:'返回购买流程',exact:true});
      assert.equal(await back.evaluate(el=>el===document.activeElement),true);
      if(js&&process.env.QF_PRICING_SHOT){await back.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await p.screenshot({path:process.env.QF_PRICING_SHOT});}
      await p.keyboard.press('Enter');
      await p.waitForURL('**/pricing/#pricing-purchase');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'pricing-purchase');
    },{viewport:{width,height:700},javaScriptEnabled:js,reducedMotion:'reduce'});
    for(const [width,js] of [[320,true],[1280,false]]) await each('an already-paid visitor can check the original order without checkout '+width,async p=>{
      const outbound=[];
      await p.route('**/*',r=>{
        const req=r.request();
        if(req.url().startsWith(entry+'/')&&req.method()==='GET')return r.continue();
        outbound.push(new URL(req.url()).origin);
        return r.abort();
      });
      for(const [hash,region,label] of [
        ['#pricing-purchase','#pricing-purchase','已付款？先核对原订单'],
        ['#pricing-web-eligibility','details:has(#pricing-web-eligibility)','已付款但网页版仍不可用？先核对原订单'],
      ]){
        await p.goto(entry+'/pricing/'+hash);
        const source=p.locator(region);
        const next=source.getByRole('link',{name:label,exact:true});
        await next.waitFor({state:'visible',timeout:1000});
        assert.equal(await next.getAttribute('href'),'/help/#entitlement-unconfirmed');
        await next.press('Enter');
        await p.waitForURL('**/help/#entitlement-unconfirmed');
        await p.waitForFunction(()=>document.activeElement.id==='entitlement-unconfirmed');
        const guide=p.locator('#entitlement-unconfirmed');
        assert.match(await guide.innerText(),/原下单渠道.*不要重复付款/s);
        assert.equal(await guide.locator('form,input,button,a[href^="/pricing/"]').count(),0);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      assert.deepEqual(outbound,[]);
    },{viewport:{width,height:700},javaScriptEnabled:js,reducedMotion:'reduce'});
    for(const [width,js] of [[320,true],[1280,false]]) await each('expiry help routes trial, renewal and web eligibility separately '+width,async p=>{
      await p.goto(entry+'/help/#expiry-next-steps');
      const faq=p.locator('#expiry');
      const targets=[
        ['试用结束：查看购买步骤','#pricing-purchase'],
        ['密钥过期：查看续费规则','#pricing-renewal'],
        ['网页版尚未开通：核对使用条件','#pricing-web-eligibility'],
      ];
      for(const [label,hash] of targets){
        const link=faq.getByRole('link',{name:label,exact:true});
        assert.equal(await link.count(),1,label);
        assert.ok((await link.boundingBox()).height>=44);
        assert.equal(await link.getAttribute('href'),'/pricing/'+hash);
      }
      const recheck=faq.getByRole('link',{name:'权益未核对或已付款：先核对原订单',exact:true});
      assert.equal(await recheck.getAttribute('href'),'#entitlement-unconfirmed');
      const eligibility=await faq.locator('#entitlement-unconfirmed').innerText();
      assert.match(eligibility,/已登录网页版.*「重新检查资格」.*不用退出/);
      assert.match(eligibility,/还在登录页.*「查询密钥」/);
      assert.match(await faq.innerText(),/未核对不等于已过期.*不要重复付款/s);
      const proHelp=faq.getByRole('link',{name:'查看 Pro 到期后的设备处理说明',exact:true});
      assert.equal(await proHelp.count(),1);
      assert.equal(await proHelp.getAttribute('href'),'/pricing/#pricing-pro');
      await proHelp.press('Enter');
      await p.waitForURL(entry+'/pricing/#pricing-pro');
      const pro=p.locator('#pricing-pro').getByRole('row').filter({hasText:'到期后'});
      assert.match(await pro.innerText(),/普通会员仍在有效期内.*超额设备.*不删除.*重新核对设备/s);
      await p.goBack();
      await p.waitForURL(entry+'/help/#expiry-next-steps');
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      if(js&&process.env.QF_EXPIRY_SHOT)await faq.screenshot({path:process.env.QF_EXPIRY_SHOT});
      for(const [label,hash] of targets){
        await p.goto(entry+'/help/#expiry-next-steps');
        await faq.getByRole('link',{name:label,exact:true}).press('Enter');
        await p.waitForURL('**/pricing/'+hash);
        assert.equal(await p.locator(hash).isVisible(),true);
        assert.equal(await p.evaluate(()=>document.activeElement.id),hash.slice(1));
        if(hash==='#pricing-renewal'){
          const renewal=p.locator('#pricing-renewal');
          assert.match(await renewal.innerText(),/已续费但仍不可用.*不要重复付款/s);
          const localHelp=p.getByRole('link',{name:'已续费仍不可用？先核对原订单',exact:true});
          assert.equal(await localHelp.count(),1);
          assert.ok((await localHelp.boundingBox()).height>=44);
          await localHelp.press('Enter');
          await p.waitForURL('**/help/#entitlement-unconfirmed');
          await p.waitForFunction(()=>document.activeElement.id==='entitlement-unconfirmed');
          const order=p.locator('#entitlement-unconfirmed');
          assert.match(await order.innerText(),/原下单渠道.*不要重复付款/s);
          assert.equal(await order.locator('form,input,button').count(),0);
          const resume=faq.getByRole('link',{name:'从续费规则来的？返回刚才的入口',exact:true});
          assert.equal(await resume.count(),1,'renewal readers need to resume at the same opener');
          assert.ok((await resume.boundingBox()).height>=44);
          await p.keyboard.press('Tab');
          assert.ok(await order.getByRole('link',{name:'无法登录？查看账号恢复说明'}).evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Tab');
          assert.ok(await resume.evaluate(el=>el===document.activeElement));
          await p.keyboard.press('Enter');
          await p.waitForURL('**/pricing/#pricing-renewal-order');
          await p.waitForFunction(()=>document.activeElement.id==='pricing-renewal-order');
          assert.ok(await localHelp.evaluate(el=>el===document.activeElement));
          assert.ok(await renewal.isVisible());
          await p.goto(entry+'/pricing/#pricing-renewal');
          await p.waitForFunction(()=>document.activeElement.id==='pricing-renewal');
          await p.keyboard.press('Tab');
          assert.equal(await p.getByRole('link',{name:'返回到期状态说明'}).evaluate(el=>el===document.activeElement),true);
          await p.keyboard.press('Enter');
          await p.waitForURL('**/help/#expiry-next-steps');
          assert.equal(await faq.evaluate(e=>e.open),true);
        }
      }
    },{viewport:{width,height:700},javaScriptEnabled:js,reducedMotion:'reduce'});
    for(const [width,js] of [[320,true],[1280,false]]) await each('feature page platform descriptions directly reach the right available or preview section '+width,async p=>{
      const destinations=[
        ['查看 Windows 下载区','#windows'],
        ['查看 Android 下载区','#android'],
        ['查看网页版使用条件','#web-access'],
        ['查看 Apple 发布状态','#apple'],
      ];
      for(const [label,hash] of destinations){
        await p.goto(entry+'/features/');
        await p.getByRole('link',{name:'多端使用',exact:true}).press('Enter');
        await p.waitForURL('**/features/#platforms');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'platforms');
        const group=p.locator('#platforms');
        const link=group.getByRole('link',{name:label,exact:true});
        assert.equal(await link.count(),1,label);
        assert.ok((await link.boundingBox()).height>=44);
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
        if(hash==='#apple'){
          const card=group.locator('.capability',{hasText:'iPhone / iPad'});
          assert.match(await card.innerText(),/尚未开放下载/);
          assert.equal(await card.locator('a[href$=".ipa"]').count(),0);
          if(js&&process.env.QF_FEATURE_PLATFORMS_SHOT)await card.screenshot({path:process.env.QF_FEATURE_PLATFORMS_SHOT});
        }
        await link.press('Enter');
        await p.waitForURL('**/download/'+hash);
        assert.equal(await p.locator(hash).isVisible(),true);
        assert.equal(await p.evaluate(()=>document.activeElement.id),hash.slice(1));
      }
    },{viewport:{width,height:720},javaScriptEnabled:js,reducedMotion:'reduce'});
    await each('browser Back restores the purchase scroll position rather than jumping to the section heading',async p=>{
      await p.goto(entry+'/pricing/#pricing-purchase');
      const next=p.getByRole('link',{name:'查看网页版开通条件'});
      await next.focus();
      const headingY=await p.locator('#pricing-purchase').evaluate(el=>Math.round(el.getBoundingClientRect().top+scrollY));
      await next.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      const previous=await p.evaluate(()=>Math.round(scrollY));
      assert.ok(previous>headingY+50,'the user read beyond the section heading before moving on');
      await p.keyboard.press('Enter');
      await p.waitForURL('**/pricing/#pricing-web-eligibility');
      await p.goBack();
      await p.waitForURL('**/pricing/#pricing-purchase');
      await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const current=await p.evaluate(()=>Math.round(scrollY));
      assert.ok(Math.abs(current-previous)<=3,`expected scroll ${previous}, got ${current}`);
      if(process.env.QF_HISTORY_SHOT)await p.screenshot({path:process.env.QF_HISTORY_SHOT});
      await p.goForward();
      await p.waitForURL('**/pricing/#pricing-web-eligibility');
      assert.equal(await p.locator('#pricing-web-eligibility').isVisible(),true);
    },{viewport:{width:320,height:540},reducedMotion:'reduce'});
    for(const [width,js] of [[320,true],[1280,false]]) await each('3.0 preview clearly separates current downloads from unreleased builds '+width,async p=>{
      await p.goto(entry+'/3.0/');
      const start=p.getByRole('link',{name:'查看发布状态',exact:true});
      await start.press('Enter');
      await p.waitForURL('**/3.0/#topic-download');
      const section=p.locator('#topic-download');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'topic-download');
      assert.match(await section.innerText(),/3.0 尚未正式发布/);
      const statuses=section.locator('.download-product[id^="preview-release-"]');
      assert.deepEqual(await statuses.evaluateAll(nodes=>nodes.map(node=>node.id)),[
        'preview-release-windows','preview-release-android','preview-release-apple','preview-release-web'
      ]);
      assert.ok(await statuses.evaluateAll(nodes=>nodes.every(el=>/未开放|未发布/.test(el.innerText))));
      assert.equal(await section.locator('a[href$=".exe"],a[href$=".apk"],a[href$=".ipa"]').count(),0);
      const stable=section.getByRole('link',{name:'查看 2.4.4 正式版下载',exact:true});
      assert.equal(await stable.count(),1);
      assert.ok((await stable.boundingBox()).height>=44);
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      if(js&&process.env.QF_STABLE_ROUTE_SHOT){await stable.focus();await p.screenshot({path:process.env.QF_STABLE_ROUTE_SHOT});}
      await stable.press('Enter');
      await p.waitForURL('**/download/');
      assert.match(await p.locator('#windows').innerText(),/2.4.4/);
      assert.match(await p.locator('#android').innerText(),/2.4.4/);
      assert.match(await p.locator('#apple').innerText(),/尚未开放/);
    },{viewport:{width,height:740},javaScriptEnabled:js,reducedMotion:'reduce'});
    for(const route of ['/','/download/','/features/']) await each(route+' 195px retains controls and labels at 200% text',async p=>{
      await p.goto(entry+route);
      const readout=await p.evaluate(()=>{
        const controls=[...document.querySelectorAll('main a,main button,main summary,main input')].filter(e=>e.getClientRects().length);
        const sizes=controls.map(e=>parseFloat(getComputedStyle(e).fontSize));
        controls.forEach((el,i)=>{el.style.fontSize=sizes[i]*2+'px';});
        return {width:document.documentElement.scrollWidth,clipped:controls.filter(el=>{
          const rect=el.getBoundingClientRect();
          return rect.right>innerWidth+1||rect.left< -1||el.scrollWidth>el.clientWidth+4;
        }).map(el=>el.textContent.trim())};
      });
      assert.equal(readout.width,195,JSON.stringify(readout));
      assert.deepEqual(readout.clipped,[]);
      if(route==='/download/'&&process.env.QF_LARGE_TEXT_SHOT)await p.locator('#windows').screenshot({path:process.env.QF_LARGE_TEXT_SHOT});
    },{viewport:{width:195,height:700},colorScheme:'dark',reducedMotion:'reduce'});
    await each('forced colors keep the chosen install tab distinct and the FAQ search focus visible',async p=>{
      await p.goto(entry+'/download/#install-platform-panel-0');
      assert.equal(await p.evaluate(()=>matchMedia('(forced-colors: active)').matches),true);
      const win=p.getByRole('tab',{name:'Windows'}), android=p.getByRole('tab',{name:'Android'});
      const border=el=>el.evaluate(e=>parseFloat(getComputedStyle(e).borderBottomWidth));
      assert.ok(await border(win)>await border(android),'selected platform needs a non-color marker');
      await win.focus();
      await p.keyboard.press('ArrowRight');
      assert.equal(await android.evaluate(el=>el===document.activeElement),true);
      assert.ok(await border(android)>await border(win),'selection marker must follow the chosen platform');
      assert.equal(await android.evaluate(e=>getComputedStyle(e).outlineStyle),'solid');
      if(process.env.QF_FORCED_COLORS_SHOT)await win.locator('..').screenshot({path:process.env.QF_FORCED_COLORS_SHOT});
      await p.goto(entry+'/help/');
      await p.locator('#faq-search').focus();
      const outline=await p.locator('.search-box').evaluate(e=>[getComputedStyle(e).outlineStyle,getComputedStyle(e).outlineWidth]);
      assert.deepEqual(outline,['solid','2px']);
      await p.keyboard.type('连接中断');
      await p.keyboard.press('Enter');
      assert.equal(await p.evaluate(()=>document.activeElement.parentElement.id),'connection');
    },{viewport:{width:320,height:700},forcedColors:'active',reducedMotion:'reduce'});
    for(const js of [true,false]) await each('narrow comparisons keep readable columns and scroll with keys, scripts '+js,async p=>{
      await p.goto(entry+'/pricing/');
      for(const [link,label] of [['试用与普通','免费试用与付费套餐对比'],['普通与 Pro 对比','普通与 Pro 会员对比']]){
        await p.getByRole('link',{name:link,exact:true}).press('Enter');
        const region=p.getByRole('region',{name:label,exact:true});
        assert.equal(await region.count(),1,label);
        await p.keyboard.press('Tab');
        assert.equal(await region.evaluate(el=>el===document.activeElement),true);
        assert.ok(await region.evaluate(el=>el.scrollWidth>el.clientWidth));
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),320);
        assert.equal(await region.locator('th[scope="col"]').count(),3);
        const focused=await region.evaluate(el=>getComputedStyle(el).outlineStyle);
        assert.equal(focused,'solid');
        await p.keyboard.press('ArrowRight');
        for(let i=0;i<12&&!(await region.evaluate(el=>el.scrollLeft>0));i++)await new Promise(resolve=>setTimeout(resolve,50));
        assert.ok(await region.evaluate(el=>el.scrollLeft>0),label+' must scroll natively when focused');
        assert.equal(await p.evaluate(()=>scrollX),0);
        if(js&&label.includes('Pro')&&process.env.QF_PRICE_TABLE_SHOT)await region.screenshot({path:process.env.QF_PRICE_TABLE_SHOT});
        await p.keyboard.press('Tab');
        assert.equal(await region.evaluate(el=>el===document.activeElement),false);
        await p.goto(entry+'/pricing/');
      }
    },{viewport:{width:320,height:700},javaScriptEnabled:js,reducedMotion:'reduce'});
    await each('desktop pricing tables still use the full available width without horizontal scrolling',async p=>{
      await p.goto(entry+'/pricing/#pricing-pro');
      for(const label of ['免费试用与付费套餐对比','普通与 Pro 会员对比']){
        const region=p.getByRole('region',{name:label,exact:true});
        assert.equal(await region.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      }
    },{viewport:{width:1280,height:700}});
    await each('text-only panel is next in keyboard order, not skipped',async p=>{
      await p.goto(entry+'/download/');
      const tab=p.getByRole('tab',{name:'Android'});
      await p.getByRole('tab',{name:'Windows'}).focus();
      await p.keyboard.press('ArrowRight');
      assert.equal(await tab.getAttribute('aria-selected'),'true');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'install-platform-panel-1');
      assert.equal(await p.locator('#install-platform-panel-1').evaluate(x=>getComputedStyle(x).outlineStyle),'solid');
      await p.keyboard.press('Shift+Tab');
      assert.equal(await tab.evaluate(x=>x===document.activeElement),true);
    },{viewport:{width:320,height:640},colorScheme:'dark'});
    for(const js of [false,true])await each('installation guides identify both platforms by visible headings, JS='+js,async p=>{
      await p.goto(entry+'/download/#install-steps');
      const info=[
        ['Windows',0,'查看 Windows 校验步骤','windows-checksum-guide'],
        ['Android',1,'对照 Android 安装包校验值','android-checksum']
      ];
      if(!js){
        assert.deepEqual(await p.locator('#install-steps').getByRole('heading',{level:3}).allTextContents(),['Windows 安装指引','Android 安装指引']);
      }
      for(const [platform,i,label,target] of info){
        const panel=p.locator('#install-platform-panel-'+i);
        if(js)await p.getByRole('tab',{name:platform,exact:true}).click();
        assert.equal(await panel.getByRole('heading',{name:platform+' 安装指引',level:3}).isVisible(),true);
        assert.equal(await panel.getByRole('heading',{level:4}).count(),3);
        if(!js&&platform==='Android'&&process.env.QF_INSTALL_LABEL_SHOT)await panel.screenshot({path:process.env.QF_INSTALL_LABEL_SHOT});
        await panel.getByRole('link',{name:label,exact:true}).press('Enter');
        await p.waitForURL('**/#'+target);
        assert.equal(await p.locator('#'+target).evaluate(x=>x===document.activeElement),true);
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
    },{javaScriptEnabled:js,viewport:{width:320,height:720},reducedMotion:'reduce'});
    for (const width of [320,1280]) for (const js of [true,false]) {
      await each('Android installation help round-trip '+width+'px JS='+js,async p=>{
        await p.goto(entry+'/download/#install-platform-panel-1');
        const panel=p.locator('#install-platform-panel-1');
        await panel.waitFor();
        const help=panel.getByRole('link',{name:'Android 安装遇到问题？'});
        assert.equal(await help.count(),1,'Android 安装步骤旁无直达答复的入口');
        assert.ok((await help.boundingBox()).height>=44);
        if(width===320&&js&&process.env.QF_ANDROID_GUIDE_SHOT){
          await help.focus();
          await p.screenshot({path:process.env.QF_ANDROID_GUIDE_SHOT});
        }
        await help.press('Enter');
        await p.waitForURL('**/help/#android-install-answer');
        const answer=p.locator('#android-install-answer');
        await answer.waitFor();
        assert.equal(await p.evaluate(()=>document.activeElement.id),'android-install-answer');
        assert.match(await answer.innerText(),/SHA-256[\s\S]*不要继续安装/);
        await p.keyboard.press('Tab');
        const uninstallHint=p.getByRole('link',{name:'查看 Android 卸载或重装前须知',exact:true});
        assert.equal(await uninstallHint.evaluate(e=>document.activeElement===e),true);
        await p.keyboard.press('Tab');
        const back=p.getByRole('link',{name:'返回 Android 安装指引'});
        assert.equal(await back.evaluate(e=>document.activeElement===e),true);
        await p.keyboard.press('Enter');
        await p.waitForURL('**/download/#install-platform-panel-1');
        assert.equal(await panel.isVisible(),true);
        assert.equal(await p.evaluate(()=>document.activeElement.id),'install-platform-panel-1');
        if(js)assert.equal(await p.getByRole('tab',{name:'Android'}).getAttribute('aria-selected'),'true');
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      },{viewport:{width,height:720},javaScriptEnabled:js,reducedMotion:'reduce'});
    }
    for (const width of [320,1280]) for (const js of [true,false]) {
      await each('Windows installation help round-trip '+width+'px JS='+js,async p=>{
        await p.goto(entry+'/download/#install-platform-panel-0');
        const panel=p.locator('#install-platform-panel-0');
        await panel.waitFor();
        const help=panel.getByRole('link',{name:'Windows 安装遇到问题？'});
        assert.equal(await help.count(),1,'Windows 安装步骤旁无直达答复的入口');
        assert.ok((await help.boundingBox()).height>=44);
        if(width===320&&js&&process.env.QF_WINDOWS_GUIDE_SHOT){
          await help.focus();
          await p.screenshot({path:process.env.QF_WINDOWS_GUIDE_SHOT});
        }
        await help.press('Enter');
        await p.waitForURL('**/help/#windows-install-answer');
        const answer=p.locator('#windows-install-answer');
        await answer.waitFor();
        assert.equal(await p.evaluate(()=>document.activeElement.id),'windows-install-answer');
        assert.match(await answer.innerText(),/SHA-256[\s\S]*不要运行/);
        await p.keyboard.press('Tab');
        const uninstallHint=p.getByRole('link',{name:'查看 Windows 卸载或重装前须知',exact:true});
        assert.equal(await uninstallHint.evaluate(e=>document.activeElement===e),true);
        await p.keyboard.press('Tab');
        const back=p.getByRole('link',{name:'返回 Windows 安装指引'});
        assert.equal(await back.evaluate(e=>document.activeElement===e),true);
        await p.keyboard.press('Enter');
        await p.waitForURL('**/download/#install-platform-panel-0');
        assert.equal(await panel.isVisible(),true);
        assert.equal(await p.evaluate(()=>document.activeElement.id),'install-platform-panel-0');
        if(js)assert.equal(await p.getByRole('tab',{name:'Windows'}).getAttribute('aria-selected'),'true');
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      },{viewport:{width,height:720},javaScriptEnabled:js,reducedMotion:'reduce'});
    }
    for (const width of [320,1280]) for (const js of [true,false]) {
      await each('Apple preparation help round-trip '+width+'px JS='+js,async p=>{
        await p.goto(entry+'/download/#apple-install-guide');
        const guide=p.locator('#apple-install-guide');
        const help=guide.getByRole('link',{name:'Apple 安装或续签遇到问题？'});
        assert.equal(await help.count(),1,'Apple 安装说明缺少对应的求助入口');
        await help.waitFor();
        assert.ok((await help.boundingBox()).height>=44);
        if (width===320&&js&&process.env.QF_APPLE_GUIDE_SHOT) {
          await help.focus();
          await p.screenshot({path:process.env.QF_APPLE_GUIDE_SHOT});
        }
        await help.press('Enter');
        await p.waitForURL('**/help/#apple-install-answer');
        const answer=p.locator('#apple-install-answer');
        await answer.waitFor();
        assert.equal(await p.evaluate(()=>document.activeElement.id),'apple-install-answer');
        assert.match(await answer.innerText(),/尚未开放下载/);
        await p.keyboard.press('Tab');
        const back=p.getByRole('link',{name:'返回 Apple 安装与续签指引'});
        assert.equal(await back.evaluate(e=>document.activeElement===e),true);
        await p.keyboard.press('Enter');
        await p.waitForURL('**/download/#apple-install-guide');
        assert.equal(await guide.isVisible(),true);
        assert.equal(await p.evaluate(()=>document.activeElement.id),'apple-install-guide');
        assert.equal(await p.locator('#apple').locator('a').evaluateAll(links=>links.some(a=>/\.ipa($|[?#])/i.test(a.href))),false);
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width);
      },{viewport:{width,height:720},javaScriptEnabled:js,reducedMotion:'reduce'});
    }
    await each('deferred install focus cannot override a reader who already moved to the tab',async p=>{
      await p.clock.install();
      await p.goto(entry+'/download/');
      // Freeze the frame callback so we can move focus before it is allowed to run.
      await p.clock.pauseAt(await p.evaluate(()=>Date.now()+100));
      await p.locator('#android').getByRole('link',{name:'查看 Android 安装说明',exact:true}).press('Enter');
      await p.waitForURL('**/download/#install-platform-panel-1');
      const panel=p.locator('#install-platform-panel-1');
      const android=p.getByRole('tab',{name:'Android',exact:true});
      await panel.focus(); // Model the browser having already focused the fragment.
      await p.keyboard.press('Shift+Tab');
      assert.ok(await android.evaluate(el=>el===document.activeElement));
      await p.clock.runFor(34);
      assert.ok(await android.evaluate(el=>el===document.activeElement),'late shortcut callback stole focus from the active tab');
      const length=await p.evaluate(()=>history.length);
      await p.keyboard.press('Home');
      await p.waitForURL('**/download/#install-platform-panel-0');
      assert.equal(await p.evaluate(()=>history.length),length);
      assert.ok(await p.getByRole('tab',{name:'Windows',exact:true}).evaluate(el=>el===document.activeElement));
    });
    await each('an explicit install shortcut enters its panel; arrows replace only the existing guide hash',async p=>{
      await p.goto(entry+'/download/');
      await p.locator('#android').getByRole('link',{name:'查看 Android 安装说明',exact:true}).press('Enter');
      await p.waitForFunction(()=>document.activeElement.id==='install-platform-panel-1');
      assert.equal(new URL(p.url()).hash,'#install-platform-panel-1');
      const length=await p.evaluate(()=>history.length);
      await p.keyboard.press('Shift+Tab');
      await p.keyboard.press('Home');
      assert.equal(new URL(p.url()).hash,'#install-platform-panel-0');
      assert.equal(await p.evaluate(()=>history.length),length);
      assert.equal(await p.getByRole('tab',{name:'Windows'}).getAttribute('aria-selected'),'true');
    });
    await each('download guide links name their own platforms and open the matching sections',async p=>{
      for(const [label,hash] of [
        ['查看 Windows 安装说明','#install-platform-panel-0'],
        ['查看 Android 安装说明','#install-platform-panel-1'],
        ['查看 Apple 安装与续签说明','#apple-install-guide'],
      ]){
        await p.goto(entry+'/download/');
        const link=p.getByRole('link',{name:label,exact:true});
        assert.equal(await link.count(),1,label);
        await link.press('Enter');
        await p.waitForURL(url=>url.hash===hash);
        assert.equal(await p.locator(hash).isVisible(),true);
        assert.equal(await p.evaluate(()=>document.activeElement.id),hash.slice(1));
      }
    },{viewport:{width:320,height:620},reducedMotion:'reduce'});
    await each('general installation help does not land in the Windows answer from the Android guide',async p=>{
      await p.goto(entry+'/download/#install-platform-panel-1');
      const help=p.getByRole('link',{name:'浏览其他安装问题',exact:true});
      assert.equal(await help.count(),1);
      const direct=p.getByRole('link',{name:'Android 安装遇到问题？',exact:true});
      assert.equal(await direct.getAttribute('href'),'/help/#android-install-answer');
      if(process.env.QF_INSTALL_ROUTES_SHOT){
        await direct.focus();
        await help.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await p.screenshot({path:process.env.QF_INSTALL_ROUTES_SHOT});
      }
      await help.press('Enter');
      await p.waitForURL('**/help/#faq');
      assert.equal(await p.locator('#faq').isVisible(),true);
      assert.equal(await p.locator('#install').evaluate(el=>el.open),false);
    },{viewport:{width:320,height:620},reducedMotion:'reduce'});
    for(const [route,prefix] of [['/','workflows'],['/download/','install-platform'],['/3.0/','topic-journey']]) await each(route+' keyboard tabs preserve modified browser shortcuts',async p=>{
      await p.goto(entry+route+'#'+prefix+'-panel-0');
      const tabs=p.getByRole('tab');
      const first=tabs.first();
      const hash=new URL(p.url()).hash;
      await first.focus();
      for(const [key,mod] of [['ArrowLeft','altKey'],['Home','ctrlKey'],['End','metaKey'],['ArrowRight','shiftKey']]){
        const accepted=await first.evaluate((el,[key,mod])=>el.dispatchEvent(new KeyboardEvent('keydown',{
          key,[mod]:true,bubbles:true,cancelable:true,
        })),[key,mod]);
        assert.equal(accepted,true,key+' '+mod+' must not be consumed by the tab strip');
        assert.equal(new URL(p.url()).hash,hash);
        assert.equal(await first.getAttribute('aria-selected'),'true');
        assert.equal(await first.evaluate(el=>el===document.activeElement),true);
      }
      await p.keyboard.press('ArrowRight');
      assert.equal(await tabs.nth(1).getAttribute('aria-selected'),'true');
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),prefix+'-panel-1');
    },{viewport:{width:320,height:620},reducedMotion:'reduce'});
    await each('going back to another guide does not leave keyboard focus on the inactive Windows tab',async p=>{
      await p.goto(entry+'/download/#install-platform-panel-1');
      await p.locator('#windows').getByRole('link',{name:'查看 Windows 安装说明',exact:true}).press('Enter');
      await p.waitForURL('**/#install-platform-panel-0');
      await p.waitForFunction(()=>document.activeElement.id==='install-platform-panel-0');
      const windows=p.getByRole('tab',{name:'Windows'});
      const android=p.getByRole('tab',{name:'Android'});
      await windows.focus();
      assert.equal(await p.evaluate(()=>document.activeElement.id),'install-platform-tab-0');
      await p.goBack();
      await p.waitForURL('**/#install-platform-panel-1');
      await p.waitForFunction(()=>document.querySelector('#install-platform-tab-1')?.getAttribute('aria-selected')==='true');
      assert.equal(await android.evaluate(el=>el===document.activeElement),true);
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'install-platform-panel-1');
    });
    await each('history restrictions do not block keyboard selection or focus',async p=>{
      await p.addInitScript(()=>{history.replaceState=()=>{throw new Error('fixture: history unavailable');};});
      await p.goto(entry+'/download/#install-platform-panel-1');
      await p.getByRole('tab',{name:'Android'}).focus();
      await p.keyboard.press('Home');
      assert.equal(await p.getByRole('tab',{name:'Windows'}).evaluate(x=>x===document.activeElement),true);
      assert.equal(await p.locator('#install-platform-panel-0').isVisible(),true);
      assert.equal(await p.locator('#install-platform-panel-1').isVisible(),false);
    });
    await each('permalinks and tab choices follow stable ids even if panels are reordered',async p=>{
      await p.goto(entry+'/download/?reordered#install-platform-panel-1');
      assert.equal(await p.getByRole('tab',{name:'Android'}).getAttribute('aria-selected'),'true');
      assert.equal(await p.locator('#install-platform-panel-1').isVisible(),true);
      const windows=p.getByRole('tab',{name:'Windows'});
      await p.waitForFunction(()=>{
        const tab=document.getElementById('install-platform-tab-0');
        const box=tab.getBoundingClientRect();
        return box.height>0&&tab.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      });
      await windows.click();
      assert.equal(await p.locator('#install-platform-panel-0').isVisible(),true);
      assert.equal(await p.locator('#install-platform-panel-1').isVisible(),false);
      assert.equal(new URL(p.url()).hash,'#install-platform-panel-0');
    },{viewport:{width:390,height:720},reducedMotion:'reduce'});
    await each('incomplete pairing degrades to readable static sections, not a broken set of choices',async p=>{
      await p.goto(entry+'/download/?incomplete');
      const group=p.locator('[data-tabs]');
      assert.equal(await group.locator('[data-panel]:visible').count(),2);
      assert.equal(await group.getByRole('tab').count(),0);
    });
    await each('plain topic arrow selection has no surprise URL change and the narrow tab strip fits',async p=>{
      await p.goto(entry+'/3.0/');
      await p.getByRole('tab',{name:'安装',exact:true}).focus();
      await p.keyboard.press('End');
      assert.equal(new URL(p.url()).hash,'');
      assert.equal(await p.getByRole('tab',{name:'异常恢复'}).getAttribute('aria-selected'),'true');
      assert.ok(await p.locator('[data-tabs]').evaluate(group=>group.scrollWidth<=group.clientWidth));
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(()=>document.activeElement.id),'topic-journey-panel-3');
    },{viewport:{width:320,height:620}});
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
