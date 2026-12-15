'use strict';
/*
 * 四个结构问题的针对性验收（不连生产、不部署）。
 * 运行：node server/ext/test-structural-four.js
 *
 * 版本身份的决定来源（改文案前核对过）：
 * - version.json 是本仓库唯一发版版本源，当前为 3.0.0。
 * - server/meshcentral/public/release.json 是已发布更新清单，翻牌前保持 2.4.4，
 *   本测试确认它没有被改写成 3.0.0 的生产发布。
 * - 线上官网首页与 product.json 在另一仓库 a718983610-sys/qfremote-website，
 *   不在本测试的修改范围内。
 * Apple 登录页没有「查询密钥」：AccountWebDestination 是固定官网入口，
 * 源码写明注册、购买与付款在官网完成，且 App 不把密码交给网页。
 * 因此改正客服与站内说明，不在 Apple 登录页补这个入口。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLicenseCore, PLANS } = require('./license-core');
const { KB_ENTRIES } = require('../friends/support/kb-data');
const { createStore } = require('../friends/support/support-store');
const { createEngine, buildAiSystemPrompt, CURRENT_RULES } = require('../friends/support/support');
const { gatePageHtml } = require('../loginshim/server');
const winLic = require('../../windows/license');

const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
function ok(name, cond) {
  assert(cond, name);
  passed++;
  console.log('ok  - ' + name);
}

function schemaRel() {
  const assets = JSON.parse(read('server/webapp/ASSETS.json'));
  const file = assets.files && assets.files['qf-schema.js'];
  if (!file) throw new Error('ASSETS.json 缺少 qf-schema.js');
  return 'server/webapp/' + file;
}
function loadStatusSummary() {
  const src = read(schemaRel());
  const start = src.indexOf('function statusSummary(j)');
  const end = src.indexOf('/* QFHooks', start);
  if (start < 0 || end < 0) throw new Error('statusSummary 未找到');
  return new Function(src.slice(start, end) + '\nreturn statusSummary;')();
}

const T = Date.parse('2026-12-13T04:00:00Z');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-structural-'));
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ shadow: false }));
const lic = createLicenseCore({ dir, mirrorFile: path.join(dir, 'mirror.json'), allowEmptyState: true });
lic.state().accounts.trialuser = {
  username: 'trialuser', createdAt: T, legacy: false,
  trial: { startAt: T, expiresMs: T + 72 * 3600000 }, contactEmail: null
};

console.log('== 1. 试用在期网页仍拒绝，文案不再说持有赠送密钥 ==');
const web = lic.evaluate('trialuser', T + 3600000, { channel: 'web' });
ok('试用在期网页 G4 且 trial=true', web.allow === false && web.code === 'G4' && web.trial === true);
const soft = lic.evaluate('trialuser', T + 3600000, { channel: 'software' });
ok('试用在期软件端仍放行', soft.allow === true && soft.trial === true);
const view = lic.buildStatusView('trialuser', T + 3600000);
ok('状态视图不把试用写成网页已开通', view.webEnabled === false && view.webBy === null);
const trialPage = gatePageHtml('trialuser', web);
ok('试用 G4 拦截页不说持有赠送密钥', trialPage.includes('免费试用仍在有效期内') && !trialPage.includes('您当前持有的密钥为免费获得'));
const giftPage = gatePageHtml('giftuser', { allow: false, code: 'G4', trial: false });
ok('非试用 G4 仍说明免费来源密钥', giftPage.includes('您当前持有的密钥为免费获得（赠送、活动发放或积分兑换）'));
const expired = lic.evaluate('trialuser', T + 73 * 3600000, { channel: 'web' });
ok('试用到期网页仍是 G2', expired.allow === false && expired.code === 'G2');
const g2page = gatePageHtml('trialuser', expired);
ok('G2 写明网页须真实付费来源，且不说不限设备', g2page.includes('已激活的真实付费来源') && !g2page.includes('网页版不限设备使用'));
const g1page = gatePageHtml('nobody', { allow: false, code: 'G1' });
ok('G1 列出四档价格', ['1 日 2 元', '7 日 6 元', '30 日 9.9 元', '永久 18 元'].every((s) => g1page.includes(s)));
ok('G1 不再写成只有 18 元', !g1page.includes('价格为 18 元') && !g1page.includes('一次性付费版本'));
ok('账本四档未改', PLANS.d1.price === 2 && PLANS.d7.price === 6 && PLANS.d30.price === 9.9 && PLANS.permanent.price === 18);

const winTrial = winLic.gateCopyFor(winLic.parseDecision(web));
ok('Windows 保留 trial 标记且试用 G4 不说持有赠送密钥', winTrial && winLic.parseDecision(web).trial === true && winTrial.body.includes('免费试用仍在有效期内') && !winTrial.body.includes('您当前持有的密钥为免费获得'));
const winG2 = winLic.gateCopyFor({ allow: false, code: 'G2', trialExpiresMs: T });
ok('Windows G2 不承诺网页不限设备', winG2.body.includes('已激活的真实付费来源') && !winG2.body.includes('网页版不限设备使用'));

console.log('== 2. 客服与知识库不再说试用能进网页，也不再以 2.3.1 摘要覆盖 ==');
const f23 = KB_ENTRIES.find((e) => e.id === 'F23');
ok('F23 正式与白话都否认试用网页', !/免费试用期间可以登录网页版|电脑端、手机端与网页版均可使用|电脑、手机和网页版都能用/.test(f23.formal + f23.plain));
ok('F23 写明试用不能登录网页版', f23.formal.includes('免费试用期间不能登录网页版') && f23.plain.includes('免费试用期间不能登录网页版'));
ok('F23 不再说三端登录页都有查询密钥', !f23.formal.includes('三端登录页') && !f23.plain.includes('三端登录页'));
ok('F23 写明 Apple 登录页没有查询密钥', f23.formal.includes('Apple 客户端登录页没有「查询密钥」') && f23.plain.includes('Apple 客户端的登录页没有「查询密钥」'));
const prompt = buildAiSystemPrompt({ tone: 'formal' });
ok('提示词不再把 2.3.1 摘要放在知识库之上', !prompt.includes('2.3.1 现行') && !prompt.includes('冲突时以 2.3.1') && !prompt.includes('与知识库冲突时以此为准'));
ok('提示词与规则摘要都否认试用网页', prompt.includes('试用期内不能使用网页版') && CURRENT_RULES.includes('试用期内不能使用网页版') && !CURRENT_RULES.includes('网页版均可使用'));

async function checkSupportFacts() {
  const store = createStore(dir);
  const engine = createEngine({
    store,
    providers: {
      async getLicenseState(account) {
        if (account === 'emptyuser') return { available: true, found: false };
        if (account === 'oldtrial') return { available: true, found: true, displayStatus: '正常', planName: 'QFRemote 试用套餐', maskedKey: '—', webEnabled: true, webBy: 'trial' };
        return { available: false };
      }
    }
  });
  {
    const s = engine.newSession('user', 'emptyuser'); store.putSession(s);
    const r = await engine.handleText(s, '我的套餐是什么');
    ok('无许可记录不再说试用期内网页可用', r[0].text.includes('不含网页版') && !r[0].text.includes('试用期内软件端与网页版均可使用'));
  }
  {
    const s = engine.newSession('user', 'oldtrial'); store.putSession(s);
    const r = await engine.handleText(s, '我的套餐是什么');
    ok('webBy=trial 的客服答复不显示已开通', r[0].text.includes('未开通') && !r[0].text.includes('已开通（试用期内'));
  }
}

checkSupportFacts().then(() => {
console.log('== 3. 状态摘要里 webBy=trial 不再显示已开通 ==');
const statusSummary = loadStatusSummary();
ok('旧试用投影显示未开通', statusSummary({ webEnabled: true, webBy: 'trial' }).includes('网页版：未开通') && !statusSummary({ webEnabled: true, webBy: 'trial' }).includes('已开通'));
ok('付费投影仍显示已开通', statusSummary({ webEnabled: true, webBy: 'paid' }).includes('网页版：已开通'));
ok('明确未开通仍显示未开通', statusSummary({ webEnabled: false, webBy: null }).includes('网页版：未开通'));

console.log('== 4. 本仓库版本出口不再把 2.3.1 当成当前版本 ==');
const ver = JSON.parse(read('version.json'));
const rel = JSON.parse(read('server/meshcentral/public/release.json'));
ok('version.json 仍是 3.0.0 且自称为唯一发版源', ver.version === '3.0.0' && ver.note.includes('唯一发版版本源'));
ok('已发布 release.json 仍是 2.4.4，没有被改成 3.0.0', rel.version === '2.4.4' && rel.android.version === '2.4.4' && rel.url.includes('QFRemote-Setup-v2.4.4.exe'));
ok('下载页仍把可下载正式版标为 2.4.4', read('website/official/download/index.html').includes('正式版 2.4.4'));
ok('更新日志仍写明 3.0 尚未正式发布', read('website/official/changelog/index.html').includes('3.0 尚未正式发布'));
const outlets = [
  'server/friends/support/support.js',
  'server/friends/support/kb-data.js',
  'server/loginshim/server.js',
  schemaRel(),
  'windows/license.js',
  'website/official/index.html',
  'website/official/download/index.html',
  'website/official/help/index.html',
  'website/official/pricing/index.html',
  'website/official/changelog/index.html',
  'docs/使用说明书.md'
];
const banned = ['当前版本 2.3.1', '2.3.1 现行', 'QFRemote-Setup-v2.3.1', 'QFRemote-v2.3.1.apk', '网页版不限设备使用', '价格为 18 元，一次购买', '已开通（试用期内）', '三端登录页'];
for (const relPath of outlets) {
  const text = read(relPath);
  for (const phrase of banned) ok(relPath + ' 不含「' + phrase + '」', !text.includes(phrase));
}
ok('Windows 与 Android 登录页仍有查询密钥', read('windows/autologin.js').includes('查询密钥') && read('android-app/lib/core/login_bridge.dart').includes('查询密钥'));
ok('Apple 登录页与官网入口枚举没有查询密钥', !read('AppleApp/Sources/AccountScreens.swift').includes('查询密钥') && !read('AppleApp/Services/Sources/AppleClientServices/AccountWebDestination.swift').includes('查询密钥'));
ok('本仓库价格页与帮助页改口 Apple 没有该入口', read('website/official/pricing/index.html').includes('Apple 客户端登录页没有该入口') && read('website/official/help/index.html').includes('Apple 客户端登录页没有「查询密钥」'));

fs.rmSync(dir, { recursive: true, force: true });
console.log('\n' + passed + ' passed');
}).catch((e) => {
  console.error('FAIL-', e && e.message ? e.message : e);
  process.exit(1);
});
