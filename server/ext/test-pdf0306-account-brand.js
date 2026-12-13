'use strict';
// PDF 03-06 回归（适配 ac/e03 公开只读形态）：红字方框套 ended 分支、unavailable 保持诚实 503、5000腾讯月卡待开放
const fs = require('fs'); const path = require('path');
const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const pages = require('./license-pages.js');
let fail = 0; const ok = (n, c) => { console.log((c ? 'PASS ' : 'FAIL ') + n); if (!c) fail++; };
ok('公开只读段存在且仅一处', (server.match(/BEGIN growth-public-read/g) || []).length === 1);
ok('活动已结束红字方框', server.includes('border:2px solid #D92D20') && server.includes('role="alert"'));
ok('ledger不可用保持503暂不可用', server.includes('活动状态暂不可用') && server.includes("code: 'GROWTH_UNAVAILABLE'"));
const w = pages.welfarePageHtml();
ok('福利中心5000腾讯月卡待开放卡', w.includes('腾讯月卡') && w.includes('5000 分') && w.includes('待开放'));
ok('待开放不可兑换(禁用且无data-redeem)', /disabled[^>]*>待开放/.test(w) && !w.includes('data-redeem="tencent"'));
ok('2000积分换7天Pro仍在', w.includes('2000 积分兑换 7 天 Pro'));
console.log(fail ? 'FAILURES ' + fail : 'TOTAL 6 PASS'); process.exit(fail ? 1 : 0);
