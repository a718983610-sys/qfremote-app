import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp,tick,deferred} from './load-app.mjs';
for (const plan of ['d1','d7','d30','permanent']) test('B01 buying '+plan+' creates one order across double click and collapse',async t=>{
 const {w,run}=loadApp(t); const flight=deferred(); let posts=0;
 w.fixtureApi=async (url,opt)=>{if(opt?.method==='POST'){posts++;return flight.promise;}return {json:{ok:true}};};
 run("S.auth='in';S.user='fixture';S.route={name:'purchase'};api=window.fixtureApi;Views.purchase(document.getElementById('view'))");
 await tick();
 const head=w.document.querySelector('[data-plan="'+plan+'"]');head.click();
 assert.equal(posts,0);
 const buy=w.document.querySelector('[data-drawer="'+plan+'"] [data-act="buy"]');
 buy.click();buy.click();head.click();head.click();await tick();assert.equal(posts,1);
 flight.resolve({json:{ok:false,msg:'fixture failure'},status:500});await tick();
 w.document.querySelector('[data-drawer="'+plan+'"] [data-act="buy-retry"]').click();await tick();assert.equal(posts,2);
});
test('B01 guest opens login without ordering',async t=>{
 const {w,run}=loadApp(t);w.logins=0;w.posts=0;
 run("S.auth='out';api=async()=>{window.posts++;return {json:{}}};showAuth=()=>window.logins++;Views.purchase(document.getElementById('view'))");await tick();
 w.document.querySelector('[data-plan]').click();w.document.querySelector('[data-act="guest-login"]').click();
 assert.equal(w.logins,1);assert.equal(w.posts,0);
});
test('A01 snapshot only reports connection when confirmed and clears across identity changes',t=>{
 const {run}=loadApp(t);
 run("S.user='fixture';QF_PRE.owner='fixture';Sess.active=true;Sess.state='connecting';Sess.stage='video-ready';Sess.nodeid='fixture-node';Sess.frame=document.createElement('iframe')");
 assert.equal(run('window.qfSessionSnapshot().sessState'),'connecting');
 run("Sess.state='connected'");assert.equal(run('window.qfSessionSnapshot().sessState'),'connected');
 run("S.user='other'");assert.equal(run('window.qfSessionSnapshot().nodeid'),'');assert.equal(run('window.qfSessionSnapshot().frameExists'),false);
});
