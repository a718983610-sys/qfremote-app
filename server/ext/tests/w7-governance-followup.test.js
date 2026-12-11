'use strict';
const {test}=require('node:test'), a=require('node:assert/strict'), ledger=require('../../forum/rejection-ledger');
const {createGovernance,gradient}=require('../../forum/governance');
const T=1900000000000,W=30*86400000, actor={user:'fixture-owner',role:'owner-session'};
function setup(){
  const profiles={alice:{mute:{until:T+1000,permanent:false},rejectEvents:[T-20,T-W]},'fixture-owner':{mute:{until:T+1000,permanent:false},rejectEvents:[]},bob:{mute:{until:null,permanent:false},rejectEvents:[]}};
  const posts={p:{id:'p',author:'alice',body:'sample',status:'rejected'}};
  const appeals={};const logs=[];const g=createGovernance({profiles,posts,appeals,replies:{},audit:e=>logs.push(e),save:()=>{},now:()=>T});
  const e=ledger.record(profiles.alice,'post','p',T);
  const correct={action:'correct-rejection',user:'alice',eventId:e.id,id:'p',type:'post',decision:'overturn',reason:'fixture decision',evidence:'fixture case proof'};
  return {profiles,posts,appeals,logs,g,correct};
}
test('native list shows only active mutes, new and in-window legacy counts',()=>{
 const {g}=setup();const r=g.list();a.deepEqual(r.muted.map(x=>x.user),['alice','fixture-owner']);a.equal(r.muted[0].rejects30d,2);a.equal(r.rejections.length,1);
});
test('delete never changes tally; verified unique overturn changes only one event once',()=>{
 const {g,correct,profiles,logs}=setup();g.apply(actor,{action:'delete',type:'post',id:'p',reason:'fixture'});a.equal(ledger.active(profiles.alice,T),2);
 const r=g.apply(actor,correct);a.equal(r.count30d,1);a.equal(r.muteChanged,false);a.equal(g.apply(actor,correct).receipt,r.receipt);a.equal(logs.filter(x=>x.action==='rejection-overturned').length,1);
});
test('absent evidence, wrong target, unknown legacy id, expired event are not eligible',()=>{
 const {g,correct,profiles}=setup();
 for(const patch of [{evidence:''},{id:'other'},{type:'reply'},{eventId:'legacy'}]) a.throws(()=>g.apply(actor,{...correct,...patch}));a.equal(ledger.active(profiles.alice,T),2);
 profiles.alice.rejectionLedger[0].at=T-W;a.throws(()=>g.apply(actor,correct),{code:'EVENT_OUTSIDE_WINDOW'});
});
test('self cases fail closed in owner views; no clearing of another active sanction from stale appeal',()=>{
 const {g,profiles}=setup();const self=g.appeal(actor.user,{reason:'fixture'});a.throws(()=>g.apply(actor,{action:'decide-appeal',appealId:self.id,decision:'approve',reason:'fixture'}),{code:'RECUSAL_REQUIRED'});
 a.throws(()=>g.apply(actor,{action:'unmute',user:actor.user,reason:'fixture'}),{code:'RECUSAL_REQUIRED'});
 const ap=g.appeal('alice',{reason:'fixture'});profiles.alice.mute.until+=100;a.throws(()=>g.apply(actor,{action:'decide-appeal',appealId:ap.id,decision:'approve',reason:'fixture'}),{code:'MUTE_REVIEW_REQUIRED'});a.ok(profiles.alice.mute.until>T);
});
test('3/4 trigger seven days, 5 triggers thirty, 8 permanent; official threshold is pending only',()=>{
 for(const [n,days] of [[3,7],[4,7],[5,30],[7,30],[8,0]]){const p={mute:{until:null,permanent:false}};gradient(p,n,T,false);if(days)a.equal(p.mute.until,T+days*86400000);else a.equal(p.mute.permanent,true);}
 const q={mute:{until:null,permanent:false}};gradient(q,4,T,true);a.equal(q.manualGradientReview.state,'PENDING');a.equal(q.mute.until,null);
});
test('owner deletion receipt redacts public fields, leaves other authors, reports and review status untouched',()=>{
 const {g,posts}=setup();posts.p.likes=['viewer'];posts.p.views=12;posts.p.reports=['pending'];
 const r=g.apply(actor,{action:'delete',type:'post',id:'p',reason:'fixture rule'});a.equal(r.deleted,true);
 a.equal(posts.p.views,0);a.deepEqual(posts.p.likes,[]);a.equal(posts.p.status,'rejected');a.deepEqual(posts.p.reports,['pending']);
 a.equal(g.notices('alice').deletions[0].reason,'fixture rule');a.deepEqual(g.notices('bob').deletions,[]);
});
