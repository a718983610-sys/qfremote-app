'use strict';
// node --test server/ext/test-b25-admin-disclosures.cjs
// Real standalone admin document. Synthesize only read results, with no keys,
// live accounts or device operations. No action endpoints can be reached.
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve(__dirname,'../webapp/tests')]}));
const {adminPageHtml}=require('./page');
let browser;
after(async()=>{if(browser)await browser.close();});
const groups=[
  {head:'keys-fold-head',body:'keys-fold-body',label:'已发放密钥',view:'license',before:'lic-issue-btn'},
  {head:'gen-fold-head',body:'gen-list',label:'生成记录',view:'genkey',before:'gen-btn'},
  {head:'bans-fold-head',body:'bans-fold-body',label:'历史记录',view:'bans'}
];
const overview={ok:true,keys:[],orders:[],bans:[{status:'expired',targetType:'account',target:'例子',code:'B1'}],
  deviceReviews:[],deviceReviewQueue:[],deviceReviewSummary:{pending:0,closed:0,shownClosed:0}};
async function fixture(t,view,failed=false){
  if(!browser)browser=await chromium.launch({executablePath:process.env.QF_CHROMIUM || undefined});
  const p=await browser.newPage({viewport:{width:320,height:700},serviceWorkers:'block'});
  p.setDefaultTimeout(9000);
  const f={p,failed,errors:[],reads:[]};
  p.on('pageerror',e=>f.errors.push(e.message));
  t.after(async()=>{await p.close();assert.deepEqual(f.errors,[]);});
  await p.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.origin!=='https://fixture.invalid'){f.errors.push(u.origin);return r.abort();}
    if(req.method()==='POST' && u.pathname==='/api/forum/sso-token')return r.fulfill({json:{ok:false}});
    if(req.method()!=='GET'){f.errors.push(req.method()+' '+u.pathname);return r.abort();}
    if(u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:adminPageHtml()});
    if(u.pathname==='/admin/api/license/overview'){f.reads.push('overview');return r.fulfill({json:overview});}
    if(u.pathname==='/admin/api/license/generated'){
      f.reads.push('generated');
      return r.fulfill(f.failed?{status:503,json:{ok:false}}:{json:{ok:true,records:[]}});
    }
    return r.fulfill({status:503,json:{ok:false}});
  });
  await p.goto('https://fixture.invalid/admin#'+view);
  await p.waitForFunction(()=>document.getElementById('keys-fold-head') && document.getElementById('bans-fold-head')
    && !document.getElementById('gen-list').textContent.includes('正在加载'));
  return f;
}
function button(p,g){ return p.locator('#'+g.head).getByRole('button',{name:new RegExp(g.label)}); }
async function check(p,g,open){
  const btn=button(p,g),box=p.locator('#'+g.body);
  assert.equal(await btn.count(),1,g.head+' must offer a named native button');
  assert.equal(await btn.evaluate(b=>b.tagName),'BUTTON');
  assert.equal(await btn.getAttribute('type'),'button');
  assert.equal(await btn.getAttribute('aria-controls'),g.body);
  assert.equal(await btn.getAttribute('aria-expanded'),String(open));
  assert.equal(await box.isVisible(),open);
  assert.equal(await box.evaluate(b=>b.hidden),!open);
  assert.equal(await p.locator('#'+g.head+' .foldchev').getAttribute('aria-hidden'),'true');
  assert.match(await btn.textContent(),open?/收起/:/展开/);
}
for (const g of groups) test(g.label+': keyboard reachability, Enter, Space, Escape, click and default collapse',async t=>{
  const {p,reads}=await fixture(t,g.view);
  await check(p,g,false);
  const btn=button(p,g);
  if(g.before){
    await p.locator('#'+g.before).focus();
    await p.keyboard.press('Tab');
  } else await btn.focus();
  assert.equal(await btn.evaluate(b=>b===document.activeElement),true);
  await p.keyboard.press('Enter');
  await check(p,g,true);
  await p.keyboard.press('Space');
  await check(p,g,false);
  await btn.click();
  await check(p,g,true);
  await p.keyboard.press('Escape');
  await check(p,g,false);
  assert.equal(await btn.evaluate(b=>b===document.activeElement),true);
  await btn.click();
  await p.locator('[data-nav="users"]').click();
  await p.locator('[data-nav="'+g.view+'"]').click();
  await check(p,g,false);
  assert.deepEqual(reads.slice().sort(),['generated','overview']);
});
test('generated read retry and Escape return focus before hiding or replacing a focused panel',async t=>{
  const f=await fixture(t,'genkey',true),{p,reads}=f;
  const g=groups[1],btn=button(p,g);
  await check(p,g,false);
  await btn.click();
  await p.keyboard.press('Tab');
  const retry=p.locator('#gen-list').getByRole('button',{name:'重新加载'});
  assert.equal(await retry.evaluate(b=>b===document.activeElement),true);
  await p.keyboard.press('Escape');
  await check(p,g,false);
  assert.equal(await btn.evaluate(b=>b===document.activeElement),true);
  await p.keyboard.press('Enter');
  await p.keyboard.press('Tab');
  f.failed=false;
  await p.keyboard.press('Enter');
  await p.waitForFunction(()=>document.querySelector('#gen-list').textContent.includes('还没有生成记录'));
  await check(p,g,true);
  assert.match(await btn.textContent(),/0 条/);
  assert.equal(await btn.evaluate(b=>b===document.activeElement),true);
  assert.equal(reads.filter(r=>r==='generated').length,2);
});
test('320px large text, async replacement and history restore keep the three controls in sync',async t=>{
  const f=await fixture(t,'license'),p=f.p;
  await p.addStyleTag({content:'.foldhead,.foldhead *{font-size:25px!important}'});
  for (const g of groups){
    await p.locator('[data-nav="'+g.view+'"]').click();
    await check(p,g,false);
    const btn=button(p,g);
    await btn.focus();
    assert.ok(await btn.evaluate(b=>{
      const r=b.getBoundingClientRect(),top=document.querySelector('.stickyhead').getBoundingClientRect().bottom;
      return r.height>=44 && r.left>=0 && r.right<=innerWidth && b.scrollWidth<=b.clientWidth &&
        r.top>=top && r.bottom<=innerHeight && document.documentElement.scrollWidth<=innerWidth;
    }));
    await p.keyboard.press('Enter');
    await check(p,g,true);
  }
  await p.locator('[data-nav="genkey"]').click();
  await button(p,groups[1]).click();
  await p.evaluate(()=>{
    dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
    dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
  });
  await check(p,groups[1],false);
  await p.locator('[data-nav="license"]').click();
  await p.locator('#lic-user').focus();
  await p.evaluate(()=>{
    window.oldHead=document.getElementById('keys-fold-head');
    loadLicense();
  });
  await p.waitForFunction(()=>document.getElementById('keys-fold-head') && !window.oldHead.isConnected);
  assert.equal(await p.evaluate(()=>document.activeElement.id),'lic-user');
  await check(p,groups[0],false);
  await button(p,groups[0]).press('Enter');
  await check(p,groups[0],true);
});
