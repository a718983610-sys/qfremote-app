'use strict';
const {createHash,createPublicKey,X509Certificate}=require('node:crypto');
const fs=require('node:fs');
const SCHEMA='qfr.web-public-intake.v1';
const path=require('node:path');
const BASE=['schema','revision','deployment','origin'];
const ROLES=['login','acl','head'];
const MAX_BYTES=24*1024;
const fp=x=>createHash('sha256').update(x).digest('hex');
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&!/^0+$/.test(v);
const sourceId=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(v)&&v!=='constructor';
function object(v, fields){
 if(!v||typeof v!=='object'||Array.isArray(v)||Reflect.ownKeys(v).length!==fields.length) throw Error();
 return Object.fromEntries(fields.map(k=>{
   const p=Object.getOwnPropertyDescriptor(v,k);
   if(!p||!Object.hasOwn(p,'value')) throw Error();
   return [k,p.value];
 }));
}
const pem=(v,label)=>typeof v==='string'&&v.length<=8192&&
 new RegExp('^-----BEGIN '+label+'-----\\r?\\n(?:[A-Za-z0-9+/=]+\\r?\\n)+-----END '+label+'-----\\r?\\n?$').test(v);
const refused=result=>Object.freeze({ok:false,result,authorized:false,ready:false});
// The packaged revision belongs to the app owner, not an approval or site module.
function packagedRevision(){
 const f=fs.openSync(path.join(__dirname,'..','..','COMMIT.txt'),
  fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const before=fs.fstatSync(f);
  if(!before.isFile()||before.size!==41) throw Error();
  const buffer=Buffer.alloc(42);
  let size=0,count;
  while(size<buffer.length&&(count=fs.readSync(f,buffer,size,buffer.length-size,null))>0) size+=count;
  const after=fs.fstatSync(f);
  if(size!==41||after.size!==41||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs) throw Error();
  const value=buffer.subarray(0,size).toString('latin1');
  if(!/^[a-f0-9]{40}\n$/.test(value)) throw Error();
  return value.slice(0,40);
 }finally{fs.closeSync(f);}
}
function comparePublicMaterial(independent,received) {
 try {
  const a=object(independent,[...BASE,'validUntil','source','spkiSha256','certificateSha256']);
  const b=object(received,[...BASE,'publicKey','certificate']);
  const now=Date.now(), expiry=Date.parse(a.validUntil);
  if(a.schema!==SCHEMA||a.revision!==packagedRevision()||!sourceId(a.deployment)||typeof a.origin!=='string'||
      !BASE.every(k=>a[k]===b[k])||typeof a.validUntil!=='string'||
      !Number.isFinite(expiry)||new Date(expiry).toISOString()!==a.validUntil||now>=expiry) return refused('CONTEXT_MISMATCH');
  const u=new URL(a.origin);
  if(u.protocol!=='https:'||u.origin!==a.origin||u.hostname.includes('*')) return refused('CONTEXT_MISMATCH');
  const origins=Object.values(object(a.source,[...ROLES,'license']));
  if(!origins.every(sourceId)||new Set(origins).size!==4) return refused('SOURCE_NOT_DISTINCT');
  const pins=object(a.spkiSha256,ROLES), values=Object.values(pins);
  if(!values.every(hash)||new Set(values).size!==3||!hash(a.certificateSha256)) return refused('INVALID_PINS');
  const keys=object(b.publicKey,ROLES);
  for(const role of ROLES){
   if(!pem(keys[role],'PUBLIC KEY')) return refused('UNRECOGNIZED_MATERIAL');
   const publicKey=createPublicKey(keys[role]);
   if(publicKey.type!=='public'||publicKey.asymmetricKeyType!=='ed25519'||
       fp(publicKey.export({type:'spki',format:'der'}))!==pins[role]) return refused('KEY_MISMATCH');
  }
  if(!pem(b.certificate,'CERTIFICATE')) return refused('UNRECOGNIZED_MATERIAL');
  const leaf=new X509Certificate(b.certificate);
  if(leaf.ca||fp(leaf.raw)!==a.certificateSha256||
      !leaf.checkHost(u.hostname,{subject:'never',wildcards:false})||
      !(Date.parse(leaf.validFrom)<=now&&now<Date.parse(leaf.validTo))) return refused('CERTIFICATE_MISMATCH');
  return Object.freeze({ok:true,result:'PUBLIC_PINS_MATCH_REVIEW_ONLY',authorized:false,ready:false});
 } catch {return refused('INVALID_INPUT');}
}
function readBounded(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try {
  const before=fs.fstatSync(fd);
  if(!before.isFile()||before.size<1||before.size>MAX_BYTES) throw Error();
  const buffer=Buffer.alloc(MAX_BYTES+1);
  let n=0,count;
  while(n<=MAX_BYTES&&(count=fs.readSync(fd,buffer,n,buffer.length-n,null))>0) n+=count;
  const after=fs.fstatSync(fd);
  if(n!==before.size||after.size!==n||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs) throw Error();
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,n)));
 } finally{fs.closeSync(fd);}
}
if(require.main===module){
 let result=refused('INVALID_INPUT');
 try{
  if(process.argv.length===4&&fs.constants.O_NOFOLLOW!==undefined)
   result=comparePublicMaterial(readBounded(process.argv[2]),readBounded(process.argv[3]));
 }catch{ /* Do not echo material, exception or local path. */ }
 process.stdout.write(JSON.stringify(result)+'\n');
 process.exitCode=result.ok?0:2;
}
module.exports={comparePublicMaterial};
