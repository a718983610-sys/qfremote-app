'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function inputs(root,env=process.env) {
  const receipt=env.QFR_ARTIFACT_RECEIPT, pin=env.QFR_ARTIFACT_RECEIPT_SHA256;
  if (!receipt || !path.isAbsolute(receipt) || !/^[a-f0-9]{64}$/.test(pin||'')) throw Error('set absolute QFR_ARTIFACT_RECEIPT and independent QFR_ARTIFACT_RECEIPT_SHA256');
  const bytes=fs.readFileSync(receipt);
  if (sha(bytes)!==pin) throw Error('receipt SHA-256 mismatch');
  const real=(p)=>(fs.realpathSync.native||fs.realpathSync)(p);
  const m=JSON.parse(bytes), base=real(path.dirname(receipt));
  const head=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const version=JSON.parse(fs.readFileSync(path.join(root,'version.json'),'utf8'));
  if(m.schema!==1 || !/^[a-f0-9]{40}$/.test(m.commit||'') || m.commit!==head || m.version!==version.version || m.build!==version.build) throw Error('receipt candidate identity mismatch');
  const out={};
  for (const key of ['exe','inner','app7z','dll','payloadManifest']) {
    const e=m.files?.[key];
    if (!e || typeof e.path!=='string' || !e.path || path.isAbsolute(e.path) || !/^[a-f0-9]{64}$/.test(e.sha256||'') || !Number.isSafeInteger(e.bytes) || e.bytes<1) throw Error('invalid receipt entry '+key);
    const file=real(path.resolve(base,e.path)), rel=path.relative(base,file);
    if (!rel || rel==='..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) throw Error('outside receipt directory: '+key);
    const stat=fs.statSync(file);
    if (!stat.isFile() || stat.size!==e.bytes || sha(fs.readFileSync(file))!==e.sha256) throw Error('artifact length/digest mismatch: '+key);
    out[key]=file;
  }
  if(new Set(Object.values(out)).size!==5 || path.basename(out.payloadManifest)!=='file-manifest.txt') throw Error('invalid artifact mapping');
  return {...out,payloadDir:path.dirname(out.payloadManifest)};
}
module.exports={inputs};
