'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const map=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const canonical=v=>JSON.stringify(v,(_,value)=>map(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);
function revokeSocialSessions(username,ports){
  const target=String(username||'').trim().toLowerCase();
  const fail=()=>({ok:false,allRevoked:false,code:'RECOVERY_SOCIAL_PENDING'});
  if(!/^[A-Za-z0-9@._+\-]{1,80}$/.test(target)||typeof ports?.clearLive!=='function')return fail();
  let fd;
  try{
    const file=ports.file;
    if(fs.readdirSync(path.dirname(file)).some(name=>name.startsWith(path.basename(file)+'.corrupt-')))return fail();
    fd=fs.openSync(file+'.recovery-lock',fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_NOFOLLOW,0o600);
    if(spawnSync('/usr/bin/flock',['-x','-w','1','3'],{stdio:['ignore','ignore','pipe',fd],timeout:2500}).status!==0)return fail();
    let read;
    try{read=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}
    catch(error){
      const memory=ports.memory(),rows=ports.kind==='forum'?memory:memory?.sessions;
      if(error.code!=='ENOENT'||!map(rows)||Object.keys(rows).length||
        fs.readdirSync(path.dirname(file)).some(name=>name.startsWith(path.basename(file)+'.tmp')||
          name.startsWith(path.basename(file)+'.recovery-tmp')))return fail();
      const live=ports.clearLive(target);
      return live?.ok===true&&!live.error?{ok:true,allRevoked:true,username:target,cleared:0}:fail();
    }
    let snapshot;
    try{if(!fs.fstatSync(read).isFile())return fail();snapshot=JSON.parse(fs.readFileSync(read,'utf8'));}
    finally{fs.closeSync(read);}
    if(!map(snapshot)||canonical(snapshot)!==canonical(ports.memory()))return fail();
    const rows=ports.kind==='forum'?snapshot:snapshot.sessions;
    if(!map(rows)||!Object.values(rows).every(r=>map(r)&&typeof r.user==='string'&&r.user.trim()&&
      Number.isSafeInteger(r.exp)&&r.exp>0))return fail();
    let count=0;
    for(const [id,row] of Object.entries(rows))if(row.user.trim().toLowerCase()===target){delete rows[id];count++;}
    const temp=file+'.recovery-tmp';
    const write=fs.openSync(temp,fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
    try{fs.writeFileSync(write,JSON.stringify(snapshot));fs.fsyncSync(write);}finally{fs.closeSync(write);}
    fs.renameSync(temp,file);
    const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
    ports.publish(snapshot);
    const live=ports.clearLive(target);
    if(live?.ok!==true||live.error)return fail();
    return{ok:true,allRevoked:true,username:target,cleared:count};
  }catch{return fail();}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}
module.exports={revokeSocialSessions};
