'use strict';

const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {createDeletionV3,DAY,STEPS}=require('./account-deletion-v3.cjs');

const account='fixture-ordinary',subject='fixture-original',other='fixture-other';
const request={account,confirmText:'注销'};
const scopes=STEPS.filter(x=>x!=='disable-account'&&x!=='delete-account');
function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qf-delete-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'state.sqlite');
  let now=1_800_000_000_000;
  function open() {
    const db=new DatabaseSync(file);
    db.exec('CREATE TABLE IF NOT EXISTS jobs (account TEXT PRIMARY KEY, body TEXT); CREATE TABLE IF NOT EXISTS owners (account TEXT PRIMARY KEY, subject TEXT, disabled INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS records (kind TEXT, subject TEXT, ref TEXT, PRIMARY KEY(kind,subject,ref))');
    const active=key=>db.prepare('SELECT subject FROM owners WHERE account=?').get(key)?.subject;
    const controller=createDeletionV3({
      now:()=>now,
      read:key=>JSON.parse(db.prepare('SELECT body FROM jobs WHERE account=?').get(key)?.body??'null'),
      write:(key,prior,next)=>{
        const result=prior===null
          ? db.prepare('INSERT INTO jobs VALUES (?,?)').run(key,JSON.stringify(next))
          : db.prepare('UPDATE jobs SET body=? WHERE account=? AND body=?').run(JSON.stringify(next),key,JSON.stringify(prior));
        if(result.changes!==1)throw Error('state changed');
      },
      verifyRequest:async()=>({subject:active(account)}),
      currentSubject:active,
    });
    const steps=Object.fromEntries(scopes.map(kind=>[kind,async ref=>{
      db.prepare('DELETE FROM records WHERE kind=? AND subject=?').run(kind,ref.subject);
      return {ok:true};
    }]));
    steps['disable-account']=async ref=>({ok:db.prepare('UPDATE owners SET disabled=1 WHERE account=? AND subject=?').run(ref.account,ref.subject).changes===1});
    steps['delete-account']=async ref=>({ok:db.prepare('DELETE FROM owners WHERE account=? AND subject=?').run(ref.account,ref.subject).changes===1});
    return {db,controller,steps,active};
  }
  const {db}=open();
  try {
    db.prepare('INSERT INTO owners (account,subject) VALUES (?,?)').run(account,subject);
    const insert=db.prepare('INSERT INTO records VALUES (?,?,?)');
    for(const kind of scopes){
      insert.run(kind,subject,'fixture-device');
      insert.run(kind,other,'unrelated-device');
    }
    insert.run('registration-ledger',subject,'byDevice:fixture-device');
    insert.run('registration-ledger',subject,'byIp:192.0.2.12');
    insert.run('registration-ledger',other,'byIp:192.0.2.12');
    insert.run('account-restrictions',subject,'frozen');
    insert.run('account-restrictions',subject,'banned');
  } finally {db.close();}
  return {open,tick:ms=>{now+=ms;}};
}

test('after database reopen a verified pre-deadline login cancels without cleanup',async t=>{
  const f=fixture(t);
  let r=f.open();
  try {a.equal((await r.controller.request(request)).status,'pending');} finally {r.db.close();}
  f.tick(15*DAY-1);r=f.open();
  try {
    a.equal(r.controller.onVerifiedLogin(account,subject).status,'cancelled');
    f.tick(1);
    a.equal((await r.controller.runDue(account,r.steps)).status,'not_due');
    a.equal(r.active(account),subject);
    a.equal(r.db.prepare('SELECT count(*) AS n FROM records WHERE subject=?').get(subject).n,scopes.length+4);
  } finally {r.db.close();}
});

test('SQLite fixture clears the old subject after 15 days, preserves another subject and accepts same-device re-registration',async t=>{
  const f=fixture(t);
  let r=f.open();
  try {a.equal((await r.controller.request(request)).status,'pending');} finally {r.db.close();}
  f.tick(15*DAY);r=f.open();
  try {
    a.equal((await r.controller.runDue(account,r.steps)).status,'executed');
  } finally {r.db.close();}
  r=f.open();
  try {
    a.equal(r.controller.status(account).status,'executed');
    a.equal(r.active(account),undefined);
    a.equal(r.db.prepare('SELECT count(*) AS n FROM records WHERE subject=?').get(subject).n,0);
    a.equal(r.db.prepare('SELECT count(*) AS n FROM records WHERE subject=?').get(other).n,scopes.length+1);
    const ids=['byDevice:fixture-device','byIp:192.0.2.12'];
    const lookup=r.db.prepare("SELECT subject FROM records WHERE kind='registration-ledger' AND ref IN (?,?) ORDER BY subject");
    a.deepEqual(lookup.all(...ids).map(row=>row.subject),[other]);
    const newSubject='fixture-rejoined';
    // Fixture only: same public address need not erase another subject's registration.
    r.db.prepare('INSERT INTO owners (account,subject) VALUES (?,?)').run(account,newSubject);
    const insert=r.db.prepare("INSERT INTO records VALUES ('registration-ledger',?,?)");
    for(const id of ids)insert.run(newSubject,id);
    a.equal(r.active(account),newSubject);
    a.equal((await r.controller.runDue(account,r.steps)).status,'not_due');
    a.deepEqual(lookup.all(...ids).map(row=>row.subject),[other,newSubject,newSubject]);
  } finally {r.db.close();}
});
