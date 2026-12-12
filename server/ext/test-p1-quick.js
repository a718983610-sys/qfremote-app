'use strict';
/* P1 快修批回归（2026-12-13 深查线3）：静态口径断言，防回退。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
function check(name, cond) { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name); } }
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 安卓名额兜底统一 2+2
const lic = read('android-app/lib/core/license.dart');
check('android ctor mobileMax default 2', lic.includes('this.slotsMobileMax = 2,'));
const sec = read('android-app/lib/ui/license_section.dart');
check('android UI fallback mobile 2 x3', (sec.match(/slotsMobileMax \?\? 2/g) || []).length === 3 && !sec.includes('slotsMobileMax ?? 1'));

// support AI 外发披露统一
const sup = read('server/friends/support/support.js');
check('support disclosure no false claim', !sup.includes('用户问题不发往任何第三方') && sup.includes('第三方 AI 服务（智谱）'));

// 业务 README 计数校正
const readme = read('qa/business-logs-20261212/README.md');
check('business readme count corrected', readme.includes('32 正向') && readme.includes('不是「34 套全过」'));

// pay-example 仓内资产 + 兜底
check('pay-example in tree', fs.statSync(path.join(root, 'server/ext/assets/pay-example.jpg')).size > 100000);
const ext = read('server/ext/server.js');
check('pay assets in-tree fallback', ext.includes("path.join(__dirname, 'assets', 'pay-example.jpg')") && ext.includes("path.join(__dirname, 'assets', 'pay-cards', cardM[1])"));

// 网页 hash 文件名与内容一致 + 引用同步
const assets = JSON.parse(read('server/webapp/ASSETS.json'));
for (const key of ['app.js', 'qf-ui.js']) {
  const name = assets.files[key];
  const buf = fs.readFileSync(path.join(root, 'server/webapp', name));
  const h = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8);
  check(key + ' hash name matches content', name.includes('-' + h + '.js'));
  check(key + ' referenced in index', read('server/webapp/index.html').includes(name));
}
const app = read('server/webapp/' + assets.files['app.js']);
check('change-password self-service entry', app.includes('/account/api/password') && !app.includes('暂无自助改密入口'));
check('bell goes forum', app.includes("$('#bellBtn').addEventListener('click', () => navigate('forum'))"));
check('search aliases', app.includes('ALIAS') && app.includes("'改密': 'profile'"));
check('support AI disclosure user-facing', app.includes('第三方 AI 服务（智谱）生成回复'));
check('delete-account self-service modal', app.includes('/account/api/delete') && app.includes('删除后，账号数据与许可密钥将被清除'));
// 服务端真接口存在（自助改密走 passmod+apply-pass 停服窗，自助删号走台账+清除通道）
check('server self-service endpoints', ext.includes("p === '/account/api/password' || p === '/account/api/delete'") && ext.includes('function runSelfSetPass') && ext.includes('function markLedgerDeleted'));

console.log(`\nP1 quick: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
