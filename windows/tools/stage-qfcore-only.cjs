'use strict';
// Local Windows QFCore-only source stage for the packager, not an installer.
// No registry/service operations or use of the legacy application manifest's file list.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

const root=path.resolve(__dirname,'..');
const runtime=Object.freeze([
  'product-window.cjs','product-native-client.cjs','product-readonly.cjs','product-touch5.cjs',
  'product-desktop.html','product-desktop.js','product-desktop.css','product-preload.js','shared.css','build/icon.png',
]);
// This static check covers known literals only; the allowlist is still required.
function verifyRuntimeTransport(file, bytes) {
  if (!/\.(?:cjs|js|html|css)$/i.test(file)) return;
  const source=bytes.toString('utf8');
  const oldRoute=/\/(?:console-engine|meshcentral|control\.ashx|api\/device\/(?:resolve|presence)|lock\/devices)(?=$|[/?#'"\x60\s])/i;
  const oldImport=/\b(?:require\s*\(\s*|import\s*(?:\(\s*)?|from\s+)['"]meshcentral(?:\/[^'"\r\n]*)?['"]/i;
  if(oldRoute.test(source)||oldImport.test(source))throw Error('retired transport in '+file);
}

function committedWindowsInputs(worktree, expectedRevision) {
  const git=(...args)=>execFileSync('git',['--literal-pathspecs','-C',worktree,...args],{maxBuffer:32*1024*1024});
  const head=git('rev-parse','--verify','HEAD^{commit}').toString().trim();
  const repo=git('rev-parse','--show-toplevel').toString().trim();
  if(!/^[0-9a-f]{40}$/.test(head)|| (expectedRevision!==undefined&&expectedRevision!==head) ||
     path.resolve(repo,'windows')!==worktree)throw Error('unexpected Windows source revision');
  return function read(file) {
    if(!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(file)||
       file.split('/').some(piece=>piece==='.'||piece==='..'))throw Error('invalid Windows input path');
    const source=path.join(worktree,file), rel='windows/'+file;
    const entry=git('ls-tree','--full-tree','-z',head,'--',rel).toString();
    const [meta,member]=entry.slice(0,-1).split('\t');
    if(!entry.endsWith('\0')||member!==rel||!/^100(?:644|755) blob [0-9a-f]{40}$/.test(meta)||
       !fs.lstatSync(source).isFile()||(fs.realpathSync.native||fs.realpathSync)(source)!==source)throw Error('unexpected Windows input: '+file);
    const bytes=git('cat-file','blob',meta.split(' ')[2]);
    if(!bytes.equals(fs.readFileSync(source)))throw Error('differs from committed Windows input: '+file);
    return bytes;
  };
}

function stage(outArg, revision) {
  if(!path.isAbsolute(outArg||''))throw Error('usage: node stage-qfcore-only.cjs /absolute/new/directory [revision]');
  const out=path.resolve(outArg);
  const read=committedWindowsInputs(root,revision);
  const pkg=JSON.parse(read('package.json'));
  if(!/^[0-9]+(?:\.[0-9]+){2}$/.test(pkg.version))throw new Error('invalid product version');
  const bytes=runtime.map(file=>[file,read(file)]);
  for(const [file,data] of bytes)verifyRuntimeTransport(file,data);
  // Exclusive destination creation preserves the previous stage and any rollback material.
  fs.mkdirSync(out,{mode:0o755});
  fs.mkdirSync(path.join(out,'build'),{mode:0o755});
  for(const [file,data] of bytes)fs.writeFileSync(path.join(out,file),data,{flag:'wx'});
  fs.writeFileSync(path.join(out,'main.js'),"'use strict';\nrequire('./product-window.cjs').start(require('electron'), null);\n",{flag:'wx'});
  fs.writeFileSync(path.join(out,'package.json'),JSON.stringify({
    name:pkg.name, productName:pkg.build.productName,version:pkg.version,main:'main.js',
    description:pkg.description,author:pkg.author,license:pkg.license
  },null,2)+'\n',{flag:'wx'});
  console.log('QFCore-only runtime staged from committed bytes (no host operations or authority injected).');
}
if (require.main===module) {
  try {
    if(process.argv.length!==3&&process.argv.length!==4)throw Error('expected output and optional revision');
    stage(process.argv[2],process.argv[3]);
  } catch(error) {
    console.error('WINDOWS CANDIDATE STAGE REFUSED:',error.message);
    process.exitCode=1;
  }
}
module.exports={committedWindowsInputs,verifyRuntimeTransport};
