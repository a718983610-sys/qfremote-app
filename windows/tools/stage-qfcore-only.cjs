'use strict';
// Local Windows QFCore-only source stage for the packager, not an installer.
// No registry/service operations or use of the legacy application manifest's file list.
const fs=require('node:fs');
const path=require('node:path');

const root=path.resolve(__dirname,'..');
const runtime=Object.freeze([
  'product-window.cjs','product-login.cjs','product-native-client.cjs','product-readonly.cjs','product-touch5.cjs',
  'product-desktop.html','product-desktop.js','product-desktop.css','product-preload.js','shared.css','build/icon.png',
]);
const outArg=process.argv[2];
if(process.argv.length!==3||!path.isAbsolute(outArg)){
  console.error('usage: node stage-qfcore-only.cjs /absolute/new/directory');
  process.exit(2);
}
const out=path.resolve(outArg);
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
if(!/^[0-9]+(?:\.[0-9]+){2}$/.test(pkg.version))throw new Error('invalid product version');
const bytes=runtime.map(file=>{
  const p=path.join(root,file);
  if(!fs.lstatSync(p).isFile()||fs.realpathSync(p)!==p)throw new Error('unexpected runtime file '+file);
  return [file,fs.readFileSync(p)];
});
// Exclusive destination creation preserves the previous stage and any rollback material.
fs.mkdirSync(out,{mode:0o755});
fs.mkdirSync(path.join(out,'build'),{mode:0o755});
for(const [file,data] of bytes)fs.writeFileSync(path.join(out,file),data,{flag:'wx'});
fs.writeFileSync(path.join(out,'main.js'),"'use strict';\nrequire('./product-window.cjs').start(require('electron'));\n",{flag:'wx'});
fs.writeFileSync(path.join(out,'package.json'),JSON.stringify({
  name:pkg.name, productName:pkg.build.productName,version:pkg.version,main:'main.js',
  description:pkg.description,author:pkg.author,license:pkg.license
},null,2)+'\n',{flag:'wx'});
console.log('QFCore-only runtime staged (no host operations, no authority injected).');
