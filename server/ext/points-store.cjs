'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const map=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
function valid(data){
  return map(data)&&map(data.users)&&Object.values(data.users).every(r=>map(r)&&
    Number.isFinite(r.totalSeconds)&&r.totalSeconds>=0&&(!Object.hasOwn(r,'earn')||
      (map(r.earn)&&Number.isSafeInteger(r.earn.balance)&&r.earn.balance>=0&&
       map(r.earn.days)&&Array.isArray(r.earn.ledger)&&r.earn.ledger.every(map))));
}
function createPointsStore(file){
  let expected, initialized=false, healthy=true;
  const unavailable=()=>Object.assign(new Error('points-ledger-unavailable'),{code:'POINTS_STORAGE_UNAVAILABLE'});
  function bytes(){
    try{
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      try{if(!fs.fstatSync(fd).isFile())throw unavailable();return fs.readFileSync(fd,'utf8');}
      finally{fs.closeSync(fd);}
    }catch(error){
      if(error.code!=='ENOENT'||initialized&&expected!==null)throw unavailable();
      try{
        if(fs.readdirSync(path.dirname(file)).some(name=>name.startsWith(path.basename(file)+'.tmp')))throw unavailable();
      }catch(probe){if(probe.code!=='ENOENT')throw unavailable();}
      return null;
    }
  }
  function assertCurrent(){
    if(!healthy||!initialized||bytes()!==expected)throw unavailable();
  }
  return{
    read(){
      if(initialized){assertCurrent();return expected===null?{users:{}}:JSON.parse(expected);}
      const raw=bytes();let value;
      try{value=raw===null?{users:{}}:JSON.parse(raw);}catch{throw unavailable();}
      if(!valid(value))throw unavailable();
      expected=raw;initialized=true;return value;
    },
    assertCurrent,
    save(data){
      if(!valid(data))throw unavailable();
      fs.mkdirSync(path.dirname(file),{recursive:true});
      const lock=fs.openSync(file+'.lock',fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);
      let published=false,openedTemp=false;
      try{
        const result=spawnSync('/usr/bin/flock',['-x','-w','1','3'],{stdio:['ignore','ignore','pipe',lock],timeout:2500});
        if(result.status!==0)throw unavailable();
        assertCurrent();
        const raw=JSON.stringify(data,null,1),tmp=file+'.tmp';
        const fd=fs.openSync(tmp,fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
        openedTemp=true;
        try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        fs.renameSync(tmp,file);published=true;expected=raw;
        const dir=fs.openSync(path.dirname(file),'r');
        try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
      }catch(error){
        // After publication an unconfirmed directory sync must be reconciled
        // by restart, never by rolling the debit back only in memory.
        if(published)healthy=false;
        else if(openedTemp){try{fs.unlinkSync(file+'.tmp');}catch{}}
        throw error;
      }finally{fs.closeSync(lock);}
    },
  };
}
module.exports={createPointsStore};
