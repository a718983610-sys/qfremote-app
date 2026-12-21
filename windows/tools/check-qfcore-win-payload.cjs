'use strict';
const fs=require('node:fs'),path=require('node:path');
const {verifyRuntimeTransport}=require('./stage-qfcore-only.cjs');
const engineFiles=Object.freeze([
  'build/icon.png','main.js','package.json','product-desktop.css','product-desktop.html','product-desktop.js',
  'product-native-client.cjs','product-preload.js','product-readonly.cjs','product-touch5.cjs','product-window.cjs','shared.css'
].sort());
function verify(stage,payload,asar){
  const resources=path.join(payload,'resources'), archive=path.join(resources,'app.asar');
  if(fs.readdirSync(resources).join()!=='app.asar'||!fs.lstatSync(archive).isFile()){
    throw Error('unexpected extra resources or unpacked app tree');
  }
  const files=[];
  for (const raw of asar.listPackage(archive)){
    const name=raw.replace(/^[\\/]/,'').replace(/\\/g,'/');
    if(!name || name==='.' || name==='..' || name.split('/').some(p=>!p||p==='.'||p==='..'))throw Error('invalid ASAR path');
    const entry=asar.statFile(archive,name,false);
    if(entry.link||entry.unpacked)throw Error('unexpected non-inline member '+name);
    if(entry.files){if(name!=='build')throw Error('unexpected ASAR directory '+name);continue;}
    files.push(name);
  }
  if(files.sort().join('\n')!==engineFiles.join('\n'))throw Error('ASAR file set differs from the QFCore-only allowlist');
  for (const name of files) {
    const expected=fs.readFileSync(path.join(stage,name)), actual=asar.extractFile(archive,name);
    verifyRuntimeTransport(name,actual);
    if(name==='package.json'){
      const a=JSON.parse(actual), b=JSON.parse(expected);
      if(['name','version','main','productName'].some(k=>a[k]!==b[k]) ||
          ['dependencies','optionalDependencies','scripts','build'].some(k=>Object.hasOwn(a,k)))throw Error('package.json identity mismatch');
    } else if(!actual.equals(expected)) throw Error('staged bytes differ: '+name);
  }
  return {files:files.length,scope:'QFCore-only Windows ASAR and resources; no install or runtime acceptance'};
}
if (require.main===module){
  if(process.argv.length!==4) process.exit(2);
  try{console.log(JSON.stringify(verify(process.argv[2],process.argv[3],require('@electron/asar'))));}
  catch(e){console.error('QFCORE WINDOWS PAYLOAD REFUSED:',e.message);process.exit(1);}
}
module.exports={verify};
