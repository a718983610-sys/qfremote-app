'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {requireTrue,checkHash}=require('./local-authority-wire.cjs');

// Two on-disk databases, one SQLite transaction through ATTACH and the
// rollback super-journal. Neither WAL nor an in-memory main DB is allowed.
const SCHEMA = [
  'CREATE TABLE metadata(singleton INTEGER PRIMARY KEY CHECK(singleton=1),identity TEXT,pair TEXT,serial INTEGER NOT NULL) STRICT',
  'CREATE TABLE floor.metadata(singleton INTEGER PRIMARY KEY CHECK(singleton=1),identity TEXT,pair TEXT) STRICT',
  'CREATE TABLE operations(op_id TEXT PRIMARY KEY,digest TEXT UNIQUE NOT NULL,action TEXT NOT NULL,committed INTEGER NOT NULL,result TEXT NOT NULL) STRICT',
  'CREATE TABLE accounts(account_id TEXT PRIMARY KEY,principal TEXT NOT NULL UNIQUE,ledger_subject TEXT NOT NULL COLLATE NOCASE UNIQUE,'
    +'mapping_revision INTEGER NOT NULL, acl_revision INTEGER NOT NULL, revocation_sequence INTEGER NOT NULL,'
    +'login_counter INTEGER NOT NULL, license_floor INTEGER NOT NULL, retired INTEGER NOT NULL CHECK(retired IN(0,1))) STRICT',
  'CREATE TABLE subjects(ledger_subject TEXT COLLATE NOCASE PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts,review TEXT NOT NULL UNIQUE) STRICT',
  'CREATE TABLE logins(login_id TEXT PRIMARY KEY,session_hash TEXT UNIQUE NOT NULL,subject_hash TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts,'
    +'mapping_revision INTEGER NOT NULL,login_generation INTEGER NOT NULL,http_expires_at_ms INTEGER NOT NULL,channel TEXT NOT NULL,'
    +'active INTEGER NOT NULL CHECK(active IN(0,1)), UNIQUE(account_id,login_generation)) STRICT',
  'CREATE TABLE devices(device_id TEXT PRIMARY KEY,key_fingerprint TEXT NOT NULL UNIQUE,account_id TEXT NOT NULL REFERENCES accounts,'
    +"device_class TEXT NOT NULL CHECK(device_class IN('pc','mobile')),binding_revision INTEGER NOT NULL,active INTEGER NOT NULL CHECK(active IN(0,1)),"
    +'activation_order INTEGER NOT NULL) STRICT',
  'CREATE INDEX account_devices ON devices(account_id,active,device_id)',
  'CREATE TABLE evidence(digest TEXT PRIMARY KEY,device_id TEXT NOT NULL REFERENCES devices,op_id TEXT NOT NULL) STRICT',
  'CREATE TABLE revocations(account_id TEXT NOT NULL REFERENCES accounts,sequence INTEGER NOT NULL,op_id TEXT NOT NULL UNIQUE,'
    +'action TEXT NOT NULL,device_id TEXT,binding_revision INTEGER,login_id TEXT,reason TEXT NOT NULL,applied_at_unix INTEGER NOT NULL,'
    +'PRIMARY KEY(account_id,sequence)) STRICT',
  'CREATE TABLE projections(session_hash TEXT PRIMARY KEY REFERENCES logins(session_hash),commit_serial INTEGER NOT NULL UNIQUE,'
    +'observed_at_unix INTEGER NOT NULL,valid_until_unix INTEGER NOT NULL,acl_revision INTEGER NOT NULL,license_revision INTEGER NOT NULL,'
    +'revocation_sequence INTEGER NOT NULL,tier TEXT NOT NULL) STRICT',
  'CREATE TABLE floor.partitions(session_hash TEXT NOT NULL,channel TEXT NOT NULL,scope TEXT NOT NULL,selector TEXT NOT NULL,commit_serial INTEGER NOT NULL,'
    +'login_sha256 TEXT NOT NULL,access_sha256 TEXT,PRIMARY KEY(session_hash,scope,selector)) STRICT',
  ...['operations','subjects','evidence','revocations'].flatMap(table=>['DELETE','UPDATE'].map(op=>
    'CREATE TRIGGER no_'+op+'_'+table+' BEFORE '+op+' ON '+table+" BEGIN SELECT RAISE(ABORT,'immutable'); END")),
].join(';\n')+';';

function ensurePrivate(p,dir) {
  const st=fs.lstatSync(p);
  requireTrue(st.uid===process.getuid() && (st.mode&0o077)===0 && fs.realpathSync(p)===p);
  requireTrue(dir?st.isDirectory():st.isFile() && st.nlink===1);
}
function flushDirectory(dir) {
  const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try {fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
}
function writeFrame(dir,name,frame) {
  checkHash(name);
  const temp=path.join(dir,'.part-'+randomBytes(20).toString('hex'));
  const fd=fs.openSync(temp,'wx',0o600);
  try {
    try {fs.writeFileSync(fd,frame);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    fs.renameSync(temp,path.join(dir,name+'.json'));
  } catch(err) {
    try{fs.unlinkSync(temp);}catch{}
    throw err;
  }
}
function transaction(db,run,write=true) {
  db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
  try {
    const result=run(db);
    db.exec('COMMIT');
    return result;
  } catch(err) {
    try {db.exec('ROLLBACK');} catch{}
    throw err;
  }
}

function openStore(root,identity,bootstrap) {
  requireTrue(typeof root==='string' && path.isAbsolute(root) && path.normalize(root)===root &&
    typeof process.getuid==='function' && Number.isInteger(fs.constants.O_NOFOLLOW));
  ensurePrivate(root,true);
  const loginDir=path.join(root,'login'),aclDir=path.join(root,'acl');
  const main=path.join(root,'state.sqlite'), index=path.join(root,'checkpoints.sqlite');
  if(bootstrap){
    requireTrue(!fs.readdirSync(root).length);
    for(const p of [loginDir,aclDir]) fs.mkdirSync(p,{mode:0o700});
    for(const p of [main,index]) fs.closeSync(fs.openSync(p,'wx',0o600));
    flushDirectory(root);
  }
  for(const p of [loginDir,aclDir]) ensurePrivate(p,true);
  for(const p of [main,index]) ensurePrivate(p,false);
  requireTrue(fs.statSync(main).dev===fs.statSync(index).dev);
  const connections=[];
  const open=(file,readOnly)=>{
    const db=new DatabaseSync(file,{readOnly,allowExtension:false,enableDoubleQuotedStringLiterals:false,timeout:200});
    connections.push(db);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;');
    if(readOnly) db.exec('PRAGMA query_only=ON');
    return db;
  };
  const close=()=>{while(connections.length) {try{connections.pop().close();}catch{}}};
  try {
    const db=open(main,false);
    db.prepare('ATTACH DATABASE ? AS floor').run(index);
    for(const name of ['main','floor']) {
      requireTrue(db.prepare('PRAGMA '+name+'.journal_mode=DELETE').get().journal_mode==='delete');
      db.exec('PRAGMA '+name+'.synchronous=FULL');
      requireTrue(db.prepare('PRAGMA '+name+'.synchronous').get().synchronous===2);
    }
    if(bootstrap) transaction(db,()=>{
      const pair=randomBytes(32).toString('hex');
      db.exec(SCHEMA);
      db.prepare('INSERT INTO metadata VALUES(1,?,?,0)').run(identity,pair);
      db.prepare('INSERT INTO floor.metadata VALUES(1,?,?)').run(identity,pair);
    });
    const anchor=db.prepare('SELECT * FROM metadata WHERE singleton=1').get();
    const floor=db.prepare('SELECT * FROM floor.metadata WHERE singleton=1').get();
    checkHash(anchor.pair);
    requireTrue(anchor.identity===identity && floor.identity===identity && anchor.pair===floor.pair);
    const reader=open(main,true),checkpoint=open(index,true);
    const storage=Object.freeze({loginDir,aclDir});
    return {storage,close,
      write:fn=>transaction(db,fn),read:fn=>transaction(reader,fn,false),
      commit:(partition,channel)=>checkpoint.prepare('SELECT commit_serial,login_sha256,access_sha256 FROM partitions WHERE '
        +'session_hash=? AND channel=? AND scope=? AND selector=?').get(partition.session_hash,channel,partition.scope,partition.selector??'')??null,
      frame:(role,key,bytes)=>writeFrame(role==='login'?loginDir:aclDir,key,bytes),
      flush:()=>{flushDirectory(loginDir);flushDirectory(aclDir);}
    };
  } catch(err){close();throw err;}
}
module.exports={openStore};
