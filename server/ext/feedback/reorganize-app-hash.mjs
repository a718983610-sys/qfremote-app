// 累计 Web 树 app 哈希名重组（round5 隔离候选）：
// 表单适配层并入 app 后内容摘要变化，文件名内嵌哈希必须同步，
// 否则静态门第 2 项 FAIL（即累计 8/9：内容 12331049 ≠ 旧名 332df498 型）。
// 用法: node reorganize-app-hash.mjs <webapp目录>
// 动作: 按 ASSETS.json 的 app.js 映射算内容 sha256 前 8 位，
//       改名 app-<hash>.js 并同步 ASSETS.json 与 index.html 引用；幂等。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const W = process.argv[2];
if (!W) { console.error('usage: node reorganize-app-hash.mjs <webapp>'); process.exit(2); }
const assetsPath = path.join(W, 'ASSETS.json');
const assets = JSON.parse(fs.readFileSync(assetsPath, 'utf8'));
const files = assets.files || assets;
const oldName = files['app.js'];
if (!oldName || !fs.existsSync(path.join(W, oldName))) {
  console.error('app.js mapping/file missing'); process.exit(1);
}
const hash8 = createHash('sha256').update(fs.readFileSync(path.join(W, oldName)))
  .digest('hex').slice(0, 8);
const newName = `app-${hash8}.js`;
if (newName === oldName) { console.log(`keep ${oldName}`); process.exit(0); }
fs.renameSync(path.join(W, oldName), path.join(W, newName));
files['app.js'] = newName;
fs.writeFileSync(assetsPath, JSON.stringify(assets, null, 2) + '\n');
const indexPath = path.join(W, 'index.html');
const index = fs.readFileSync(indexPath, 'utf8');
if (!index.includes(oldName)) { console.error('index.html does not reference ' + oldName); process.exit(1); }
fs.writeFileSync(indexPath, index.split(oldName).join(newName));
console.log(`rename ${oldName} -> ${newName}`);
console.log('rewrite refs in ASSETS.json, index.html');
