'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const {fixture,device,prefix}=require('../../ext/lea/test/ai-session-fixture.cjs');
const web=path.resolve(__dirname,'..');
const origin='https://qfr-keys.invalid';
const mime={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json'};

async function pageFor(t,width=390,options={}) {
  const lea=fixture(t,options);
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width,height:850},acceptDownloads:true});
  p.setDefaultTimeout(4500);
  const writes=[],errors=[],recorded=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',async r=>{
    const req=r.request(), u=new URL(req.url());
    if (u.origin!==origin) return r.abort();
    if (u.pathname.startsWith(prefix+'/')) {
      const route=u.pathname.slice(prefix.length);
      const body=req.method()==='POST'?req.postDataJSON()||{}:undefined;
      if (body) writes.push({route,body});
      const receipt=await lea.call(route,{body});
      if (receipt.json.key) recorded.push(receipt.json);
      return r.fulfill({status:receipt.status,json:receipt.json});
    }
    if (u.pathname==='/license/api/me') return r.fulfill({json:{ok:true,username:'alice',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    if (u.pathname==='/home/api/stats') return r.fulfill({json:{ok:true,user:'alice',devices:[]}});
    const f=path.resolve(web,'.'+u.pathname);
    if (!f.startsWith(web+path.sep)|| !mime[path.extname(f)]) return r.fulfill({status:404,body:''});
    try { return await r.fulfill({body:await fs.readFile(f),contentType:mime[path.extname(f)]}); }
    catch { return r.fulfill({status:404,body:''}); }
  });
  return {p,lea,writes,errors,recorded,visit:()=>p.goto(origin+'/index.html#apikeys')};
}

test('narrow-screen key lifecycle uses the real LEA handlers and never puts a secret in the guide',async t=>{
  const {p,lea,writes,errors,recorded,visit}=await pageFor(t);
  await visit();
  const setting=k=>p.locator('[data-perm="'+k+'"]');
  const waitSaved=()=>p.locator('#ak-perm-out').getByText(/权限已保存/).waitFor();
  await setting('keyboard').waitFor();
  assert.equal(await p.locator('[data-perm]').count(),15);
  assert.equal(await setting('keyboard').isChecked(),true);
  assert.equal(await setting('dangerousConfirmation').isChecked(),false);
  assert.equal(await p.locator('#ak-device').inputValue(),device);
  await p.locator('#ak-gen').click();
  const plain=p.locator('#ak-plain');
  await plain.waitFor();
  const first=recorded[0];
  assert.ok(first && await plain.inputValue()===first.key);
  assert.equal(await plain.getAttribute('type'),'password');
  const guide=p.locator('#ak-manual textarea');
  const manual=await guide.inputValue();
  assert.ok(manual.includes(first.key_id) && manual.includes(device) && !manual.includes(first.key));
  const [download]=await Promise.all([p.waitForEvent('download'),p.locator('#ak-download').click()]);
  assert.ok(await fs.readFile(await download.path(),'utf8')===manual);
  assert.ok(!JSON.stringify(await p.context().storageState()).includes(first.key));
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await p.locator('#ak-reveal').click();
  assert.equal(await plain.getAttribute('type'),'text');
  await p.locator('#ak-hide').click();
  assert.equal(await plain.count(),0);
  await setting('keyboard').uncheck();
  await waitSaved();
  assert.equal(await guide.count(),0);
  assert.equal(lea.permissionStore.check('alice','ui.input').ok,false);
  await p.locator('[data-guide]').first().click();
  assert.match(await guide.inputValue(),/"keyboard":false/);
  await p.locator('[data-replace]').first().click();
  await p.getByRole('button',{name:'确认换钥'}).click();
  await plain.waitFor();
  const second=recorded[1];
  assert.ok(second && first.key!==second.key && await plain.inputValue()===second.key);
  assert.ok(!(await guide.inputValue()).includes(first.key_id));
  assert.equal(second.permissions.items.keyboard,false);
  assert.equal((await lea.call('/me',{key:first.key})).status,401);
  await setting('dangerousConfirmation').check();
  await waitSaved();
  await p.locator('#ak-enable-all').click();
  await waitSaved();
  assert.equal(await setting('keyboard').isChecked(),true);
  assert.equal(await setting('dangerousConfirmation').isChecked(),true);
  await p.locator('[data-revoke="'+second.key_id+'"]').click();
  await p.getByRole('dialog').getByRole('button').last().click();
  await plain.waitFor({state:'detached'});
  assert.equal((await lea.call('/me',{key:second.key})).status,401);
  assert.equal(writes.filter(w=>w.route==='/keys').length,2);
  assert.deepEqual(errors,[]);
});

test('multiple devices need an explicit selection and pagehide clears the one-time key and guide',async t=>{
  const {p,lea,visit,recorded,errors}=await pageFor(t,1100);
  const other='OTHERDEVICE987654321';
  lea.core.recordBinding(other,'alice','test');
  await visit();
  assert.equal(await p.locator('#ak-gen').isDisabled(),true);
  await p.locator('#ak-device').selectOption(other);
  await p.locator('#ak-gen').click();
  await p.locator('#ak-plain').waitFor();
  assert.equal(recorded[0].record.device_scope,other);
  await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  assert.equal(await p.locator('#ak-plain,#ak-manual textarea').count(),0);
  assert.deepEqual(errors,[]);
});

test('two completed orders, one claimant, exhaustion and device-preserving replacement',async t=>{
  const available=['paid001','paid002'].map((order_id,i)=>({order_id,plan_name:'仅测试',plan:'d1',
    quota_limit:i+1,expires_at:Date.now()+86400000}));
  const plan=(_account,_device,_key,_old,{used,orderId})=>{
    const row=available.find(r=>!used.has(r.order_id) && r.order_id===orderId);
    if (!row) throw Error('unavailable');
    return {planId:row.order_id,quotaLimit:row.quota_limit,expiresAt:row.expires_at};
  };
  plan.list=(_account,used)=>available.filter(r=>!used.has(r.order_id));
  const {p,lea,visit,writes,recorded,errors}=await pageFor(t,375,{plan});
  await visit();
  const generate=p.locator('#ak-gen');
  assert.equal(await generate.isDisabled(),true);
  await p.locator('#ak-order').selectOption('paid001');
  await generate.click();
  await p.locator('#ak-plain').waitFor();
  assert.equal(recorded[0].record.quota_remaining,1);
  assert.equal((await lea.exec(recorded[0].key)).status,200);
  await p.reload();
  await p.locator('#ak-list').getByText(/额度已用完/).waitFor();
  assert.equal(await p.locator('#ak-order').inputValue(),'paid002');
  await generate.click();
  await p.getByRole('button',{name:'确认换钥'}).click();
  await p.locator('#ak-plain').waitFor();
  await p.locator('#ak-plans').getByText(/暂无可用订单/).waitFor();
  assert.equal(await generate.isDisabled(),true);
  assert.equal(recorded[1].record.quota_remaining,2);
  assert.equal(recorded[1].record.device_scope,device);
  assert.equal(recorded[1].record.replaces_key_id,recorded[0].key_id);
  assert.deepEqual(writes.filter(w=>w.route==='/keys').map(w=>w.body.order_id),['paid001','paid002']);
  assert.deepEqual(errors,[]);
});

test('exported quotas guide selection of the matching device, order and predecessor on mobile',async t=>{
  const dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'qfr-export-browser-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'orders.json');
  const {keyPlanSource}=require('../../ext/lea/key-plans');
  const {p,lea,visit,recorded,errors}=await pageFor(t,375,{plan:keyPlanSource(file)});
  const other='SECONDDEVICE23456789';
  lea.core.recordBinding(other,'alice','test');
  const base={status:'paid',account_id:'alice',device_id:device,quota_limit:2,expires_at:Date.now()+900000};
  const orders=[{...base,order_id:'order1'},{...base,order_id:'order2',device_id:other}];
  const save=()=>fs.writeFile(file,JSON.stringify({orders}));
  await save();
  await visit();
  const target=p.locator('#ak-device');
  const generate=p.locator('#ak-gen');
  const select=p.locator('#ak-order');
  await target.selectOption(other);
  await select.selectOption('order1');
  assert.equal(await generate.isDisabled(),true);
  await target.selectOption(device);
  assert.equal(await generate.isDisabled(),false);
  await generate.click();
  await p.locator('#ak-plain').waitFor();
  await p.locator('[data-replace]').waitFor();
  assert.equal(await p.locator('[data-replace]').isDisabled(),true);
  orders.push({...base,order_id:'order3',replace_key_id:recorded[0].key_id,quota_limit:5});
  await save();
  await p.locator('#ak-refresh-plans').click();
  await select.selectOption('order3');
  assert.equal(await p.locator('[data-replace]').isDisabled(),false);
  await p.locator('[data-replace]').click();
  await p.getByRole('button',{name:'确认换钥'}).click();
  await p.locator('#ak-manual textarea').waitFor();
  assert.equal(recorded[1]?.record.replaces_key_id,recorded[0].key_id);
  assert.equal(recorded[1].record.quota_remaining,5);
  assert.equal((await lea.call('/me',{key:recorded[0].key})).status,401);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
});
