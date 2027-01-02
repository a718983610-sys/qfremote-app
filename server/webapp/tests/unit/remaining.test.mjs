import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp,tick,deferred} from './load-app.mjs';
for(const page of ['device','files'])test('B06 '+page+' rejects old-account stats before global assignment',async t=>{
 const {w,run}=loadApp(t),flight=deferred();w.fixtureApi=()=>flight.promise;
 run("S.user='a';S.sessGen=1;S.stats=null;api=window.fixtureApi;window.pending=Views."+page+"(document.getElementById('view'),'PC',renderSeq)");
 run("S.user='b';S.sessGen++;clearAccountData()");
 flight.resolve({status:200,json:{ok:true,devices:[{name:'PC-A'}]}});await run('window.pending');
 assert.equal(run('S.stats'),null);
});
test('B07 delayed continue cannot paint another account purchase instance',async t=>{
 const {w,run}=loadApp(t),flight=deferred();w.fixtureApi=()=>flight.promise;
 run("S.auth='in';S.user='a';api=window.fixtureApi;window.pending=Views.purchase(document.getElementById('view'),'old-order')");
 run("S.user='b';S.sessGen++;Views.purchase(document.getElementById('view'))");
 const before=w.document.getElementById('view').innerHTML;
 flight.resolve({json:{ok:true,order:{id:'old-order',plan:'d1',status:'pending_pay',remainingSec:500,amount:2},pay:{remainingSec:500}}});await run('window.pending');
 assert.equal(w.document.getElementById('view').innerHTML,before);
});
test('B08 account draft keys isolate forum, reply and support and discard unowned legacy drafts',t=>{const {run}=loadApp(t);for(const kind of ['forum','reply','support']){run("sessionStorage.setItem('qf-"+(kind==='reply'?'reply-draft:p':kind+'-draft')+"','old')");const a=run("accountDraftKey('"+kind+"','p','a')"),b=run("accountDraftKey('"+kind+"','p','b')");assert.notEqual(a,b);assert.notEqual(a,run("accountDraftKey('"+kind+"','p',null)"));}});
for(const close of ['button','programmatic','all'])test('B13 '+close+' dismisses confirmation as cancellation exactly once',async t=>{const {w,run}=loadApp(t);run("window.cancelled=0;window.accepted=0;confirmModal('test','test','yes',()=>window.accepted++,()=>window.cancelled++)");if(close==='button')w.document.querySelector('.modal-close').click();else run(close==='all'?'closeAllModals()':'closeModal()');run('closeAllModals()');assert.equal(w.cancelled,1);assert.equal(w.accepted,0);});
test('B05 API key generation arriving after identity change cannot reveal plaintext',async t=>{
 const {w,run}=loadApp(t),flight=deferred();w.fixtureApi=async(url,opt)=>opt?.method==='POST'?flight.promise:{status:200,json:{ok:true,keys:[]}};
 run("S.auth='in';S.user='a';api=window.fixtureApi;window.pending=Views.apikeys(document.getElementById('view'))");await run('window.pending');
 w.document.getElementById('ak-pw').value='synthetic-password';w.document.getElementById('ak-gen').click();
 run("S.user='b';S.sessGen++;clearAccountData();document.getElementById('view').innerHTML='account-b'");
 flight.resolve({status:200,json:{ok:true,key:'SYNTHETIC-PLAINTEXT'}});await tick();
 assert.equal(w.document.getElementById('view').textContent,'account-b');assert.equal(w.document.body.textContent.includes('SYNTHETIC-PLAINTEXT'),false);
});
test('B04 same-user cache timestamps do not trigger session checks or redraws',async t=>{const {w,run}=loadApp(t);run("S.auth='in';S.user='a';window.calls=0;checkSession=async()=>window.calls++;render=()=>{};renderNavs=()=>{}");for(let n=0;n<5;n++)w.dispatchEvent(new w.StorageEvent('storage',{key:'qf-console-cache',newValue:JSON.stringify({user:'a',at:n})}));await tick();assert.equal(w.calls,0);w.dispatchEvent(new w.StorageEvent('storage',{key:'qf-console-cache',newValue:JSON.stringify({user:'b'})}));await tick();assert.equal(w.calls,1);});
test('B09 ambiguous device names show a choice and never query or render the first lock',async t=>{const {w,run}=loadApp(t);w.calls=0;w.fixtureApi=async()=>{w.calls++;return {json:{}};};run("S.user='a';S.stats={devices:[{name:'PC',id:'one',group:'g1',online:true},{name:'PC',id:'two',group:'g2',online:true}]};api=window.fixtureApi;window.pending=Views.device(document.getElementById('view'),'PC')");await run('window.pending');assert.equal(w.document.querySelectorAll('[data-device-choice]').length,2);assert.equal(w.document.querySelector('#lockBody'),null);assert.equal(w.calls,0);});
test('B19 duplicate publish sends once and late success keeps the edited draft',async t=>{const {w,run}=loadApp(t),flight=deferred();let posts=0;w.fixtureApi=async url=>({status:200,json:{ok:true,boards:[{id:'help',name:'help'}],posts:[]}});w.fixtureForum=async(url,opt)=>{if(opt?.method==='POST'){posts++;return flight.promise;}return {status:200,json:{ok:true,posts:[]}};};run("S.user='a';S.auth='in';S.route={name:'forum'};api=window.fixtureApi;forumFetch=window.fixtureForum;window.pending=Views.forum(document.getElementById('view'))");await run('window.pending');const title=w.document.getElementById('fo-title'),body=w.document.getElementById('fo-body'),button=w.document.getElementById('fo-pub');title.value='first';body.value='first body';button.click();button.click();await tick();assert.equal(posts,1);body.value='new draft';body.dispatchEvent(new w.Event('input'));flight.resolve({json:{ok:true}});await tick();assert.equal(body.value,'new draft');assert.equal(button.disabled,false);});
for(const otherDraft of ['', 'draft-b'])test('C01 late send failure preserves both conversations '+otherDraft,async t=>{const {w,run}=loadApp(t),flight=deferred();w.reply=flight.promise;run("S.auth='in';S.user='me';CH.currentWith='a';CHV={view:document.getElementById('view'),hooks:{}};CHV.view.innerHTML='<input id=chInput value=draft-a>';chConvKey=async()=>({});window.QFChatCrypto={sealMessage:()=>({nonce:'synthetic',cipher:'synthetic'})};cq=async()=>{await window.reply;throw Error('offline')};window.pending=chSendMessage()");await tick();run("CH.currentWith='b';document.getElementById('chInput').value="+JSON.stringify(otherDraft)+";chDraftSave('b',document.getElementById('chInput').value)");flight.resolve();await run('window.pending');assert.equal(run("chDraftLoad('a')"),'draft-a');assert.equal(run("chDraftLoad('b')"),otherDraft);});
