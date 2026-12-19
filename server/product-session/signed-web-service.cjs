'use strict';

const {lstatSync,openSync,closeSync,fstatSync,readSync,constants}=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const APPROVAL_LIMIT=24*1024;
function readApproval() {
  // The operator sources this pin from the independently reviewed scope,
  // never from the incoming approval file or the site adapter itself.
  const expected=process.env.QFR_WEB_APPROVAL_SHA256;
  if(typeof expected!=='string'||!(/^[0-9a-f]{64}$/.test(expected))) throw Error('APPROVAL_REFUSED');
  if(constants.O_NOFOLLOW===undefined||constants.O_NONBLOCK===undefined) throw Error('APPROVAL_REFUSED');
  const fd=openSync(join(__dirname,'signed-web-approval.json'),
    constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const before=fstatSync(fd);
    if(!before.isFile()||before.size<1||before.size>APPROVAL_LIMIT) throw Error('APPROVAL_REFUSED');
    const buf=Buffer.alloc(APPROVAL_LIMIT+1);
    let n=0,count;
    while(n<buf.length&&(count=readSync(fd,buf,n,buf.length-n,null))>0) n+=count;
    const after=fstatSync(fd);
    if(n!==before.size||n!==after.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)
      throw Error('APPROVAL_REFUSED');
    const raw=buf.subarray(0,n);
    if(createHash('sha256').update(raw).digest('hex')!==expected) throw Error('APPROVAL_REFUSED');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  } finally { closeSync(fd); }
}

// Only a reviewed module installed in the administrator-owned application tree.
// No alternate module or listen address can be supplied by a request or environment.
async function main() {
  const site=join(__dirname,'signed-web-site.cjs');
  if(!lstatSync(site).isFile()) throw Error('SITE_MODULE_REFUSED');
  const approved=readApproval();
  const options=require(site);
  if(typeof options!=='function') throw Error('SITE_MODULE_REFUSED');
  const proposed=options();
  if(!proposed||typeof proposed!=='object'||Array.isArray(proposed)||
      Reflect.ownKeys(proposed).length!==2) throw Error('SITE_MODULE_REFUSED');
  const fields=['web','port'].map(key=>Object.getOwnPropertyDescriptor(proposed,key));
  if(fields.some(value=>!value||!Object.hasOwn(value,'value'))) throw Error('SITE_MODULE_REFUSED');
  const [web,port]=fields.map(field=>field.value);
  const {makeApprovedWebSite}=require('./signed-web-approved-site.cjs');
  const {startPreparedWeb}=require('./signed-web-startup.cjs');
  const instance=await startPreparedWeb(makeApprovedWebSite({approved,web,port}));
  const stop=()=>{void instance.close();};
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
  console.log('SIGNED_WEB_LISTEN 127.0.0.1:'+instance.address.port);
}

main().catch(()=>{
  // The approved composition could handle credentials; do not emit raw exceptions.
  console.error('SIGNED_WEB_SERVICE_REFUSED');
  process.exitCode=1;
});
