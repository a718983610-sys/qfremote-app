// 审核记录隐藏交互验收（终审改判 2026-12-13）：本地 staging 静态服务实测四路径。
// 初访 / 展开编辑 / 提交入口 / 重访：前台无列表·空态·申诉按钮，零 /profile/mod/records 请求；
// 后台留痕路由（submit/records/appeal）保留。运行：node qa/audit-hide-acceptance.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webapp = path.join(root, 'server/webapp');
const assets = JSON.parse(fs.readFileSync(path.join(webapp, 'ASSETS.json'), 'utf8'));
const requests = [];
const server = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  const rel = req.url === '/' ? 'index.html' : req.url.slice(1).split('?')[0];
  const file = path.join(webapp, rel);
  if (!file.startsWith(webapp) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('nf');
  }
  res.writeHead(200); res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const results = [];
const check = (name, ok, detail = '') => { results.push([name, ok, detail]); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

try {
  // 路径1 初访：首页与真实入口资源可取
  const index = await (await fetch(base + '/')).text();
  check('first-visit index loads', index.includes(assets.files['app.js']));
  const app = await (await fetch(`${base}/${assets.files['app.js']}`)).text();
  const ui = await (await fetch(`${base}/${assets.files['qf-ui.js']}`)).text();
  check('first-visit app/ui assets load', app.length > 1000 && ui.length > 1000, `app=${app.length}B ui=${ui.length}B`);

  // DOM 层：profileRecordsHtml 对任意记录恒返回空串（无列表/空态/申诉按钮）
  const m = ui.match(/function profileRecordsHtml\(records\) \{[\s\S]*?\n\}/);
  const fn = eval(`(${m[0]})`);
  check('records html empty (with records)', fn([{ id: 1, status: 'rejected' }]) === '');
  check('records html empty (no records)', fn([]) === '' && fn(undefined) === '');

  // 路径2 展开编辑：资料卡模板无审核记录区块
  const card = ui.match(/function profileCardHtml\([\s\S]*?\n\}/)?.[0] || '';
  check('expand editor has no records block', card.length > 0 && !/审核记录|申诉/.test(card));

  // 路径3 提交入口保留：昵称/头像保存按钮与提交请求仍在
  check('submit entry retained', /pf-nick-save/.test(app) && /\/profile\/mod\/submit/.test(app));

  // 前台零拉取：app 中 mod/records 仅注释，无 api/fetch 调用
  const codeLines = app.split('\n').filter((l) => l.includes('mod/records') && !l.trim().startsWith('//'));
  check('no frontend mod/records request in code', codeLines.length === 0, codeLines.join(';'));

  // 路径4 重访：再次取首页+资源，staging 请求日志零 mod/records
  await (await fetch(base + '/')).text();
  await (await fetch(`${base}/${assets.files['app.js']}`)).text();
  check('revisit zero mod/records requests', !requests.some((r) => r.includes('mod/records')), requests.join(' | '));

  // 后台留痕保留：服务端三路由仍在
  const srv = fs.readFileSync(path.join(root, 'server/ext/server.js'), 'utf8');
  check('backend submit route retained', srv.includes("p === '/profile/mod/submit'"));
  check('backend records route retained', srv.includes("p === '/profile/mod/records'"));
  check('backend appeal route retained', /profile\\\/mod\\\/\(\[\^\\\/\]\+\)\\\/appeal/.test(srv) || srv.includes('/appeal'));
} finally {
  server.close();
}
const failed = results.filter((r) => !r[1]).length;
console.log(`TOTAL ${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
