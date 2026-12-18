'use strict';

// Server-owned, local, monotonic replay fence. No account, login, bearer or
// proof body is stored. All gateway processes must use the same fenced DB.
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {KeyObject}=require('node:crypto');
const {sha,checkId,checkHash,positive,canon,requireTrue,now}=require('./local-authority-wire.cjs');
const handles=new WeakMap();
const MAX_IN_TIME_WINDOW=16384;
const MAX_LIFETIME=90;
function proofKey(config) {
  checkId(config.issuer);checkId(config.deployment);
  requireTrue(typeof config.origin==='string' && config.origin.startsWith('https://') &&
    URL.canParse(config.origin) && new URL(config.origin).origin===config.origin);
  const pub=config.publicKey;
  requireTrue(pub instanceof KeyObject && pub.type==='public' && pub.asymmetricKeyType==='ed25519');
  return sha(canon({schema:'qfr.native-replay.v1',issuer:config.issuer,deployment:config.deployment,
    origin:config.origin,publicKey:sha(pub.export({type:'spki',format:'der'}))}));
}
function protectedPath(f,directory) {
  const s=fs.lstatSync(f);
  requireTrue(s.uid===process.getuid() && (s.mode&0o077)===0 && fs.realpathSync(f)===f &&
    (directory?s.isDirectory():s.isFile()&&s.nlink===1));
}
function openNativeReplayGuard(root,config,{bootstrap=false}={}) {
  let db;
  try{
    requireTrue(typeof root==='string'&&path.isAbsolute(root)&&path.normalize(root)===root&&
      typeof process.getuid==='function'&&typeof bootstrap==='boolean');
    const identity=proofKey(config);
    protectedPath(root,true);
    const file=path.join(root,'native-requests.sqlite');
    if(bootstrap){
      requireTrue(fs.readdirSync(root).length===0);
      fs.closeSync(fs.openSync(file,'wx',0o600));
    }
    protectedPath(file,false);
    db=new DatabaseSync(file,{allowExtension:false,enableDoubleQuotedStringLiterals:false,timeout:150});
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;');
    requireTrue(db.prepare('PRAGMA journal_mode').get().journal_mode==='delete' &&
      db.prepare('PRAGMA synchronous').get().synchronous===2);
    if(bootstrap) {
      db.exec('BEGIN IMMEDIATE');
      try{
        db.exec('CREATE TABLE deployment(singleton INTEGER PRIMARY KEY CHECK(singleton=1),identity TEXT NOT NULL,'+
          'last_unix INTEGER NOT NULL) STRICT; CREATE TABLE consumed(nonce_digest TEXT PRIMARY KEY,expires_unix INTEGER NOT NULL) STRICT; '+
          'CREATE INDEX consumed_expiry ON consumed(expires_unix);');
        db.prepare('INSERT INTO deployment VALUES(1,?,0)').run(identity);
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      const fd=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
      try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    }
    requireTrue(db.prepare('SELECT identity FROM deployment WHERE singleton=1').get()?.identity===identity);
    const consume=(digest,expiresUnix,time)=>{
      try{
        checkHash(digest);positive(expiresUnix);positive(time);
        requireTrue(Math.abs(now()-time)<=1&&expiresUnix>time&&expiresUnix-time<=MAX_LIFETIME);
        db.exec('BEGIN IMMEDIATE');
        try{
          const anchor=db.prepare('SELECT identity,last_unix FROM deployment WHERE singleton=1').get();
          requireTrue(anchor?.identity===identity&&anchor.last_unix<=time);
          db.prepare('DELETE FROM consumed WHERE expires_unix<=?').run(time);
          requireTrue(db.prepare('SELECT COUNT(*) AS n FROM consumed').get().n<MAX_IN_TIME_WINDOW);
          db.prepare('INSERT INTO consumed VALUES(?,?)').run(digest,expiresUnix);
          db.prepare('UPDATE deployment SET last_unix=? WHERE singleton=1').run(time);
          db.exec('COMMIT');
          return true;
        }catch(e){try{db.exec('ROLLBACK');}catch{}return false;}
      }catch{return false;}
    };
    const handle=Object.freeze({close(){
      if (handles.delete(handle)) db.close();
    }});
    handles.set(handle,{identity,consume});
    return handle;
  }catch{try{db?.close();}catch{}return null;}
}
function bindNativeReplayGuard(handle,config) {
  const stored=handles.get(handle);
  requireTrue(stored?.identity===proofKey(config));
  return (...args)=>handles.has(handle)&&stored.consume(...args);
}
module.exports={openNativeReplayGuard,bindNativeReplayGuard};
