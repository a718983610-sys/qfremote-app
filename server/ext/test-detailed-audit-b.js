'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const points = require('./points-core');
const { welfarePageHtml } = require('./license-pages');
let pass = 0; const ok = (name, cond) => { assert.ok(cond, name); pass++; console.log('PASS', name); };
const now = Date.parse('2026-12-13T12:00:00+08:00');
function recWith(spends) {
  const r = points.newRecord(now);
  points.ensureEarn(r, now);
  r.earn.ledger = spends.map((at) => ({ at, kind: 'spend', delta: -2000, balance: 0, note: '福利兑换 QFRemote Pro 7日' }));
  return r;
}
ok('本月未兑可兑', points.proPointsRedeemGate(recWith([]), now).ok);
ok('本月已兑1次拦截', points.proPointsRedeemGate(recWith([now - 86400000]), now).code === 'PRO_POINTS_MONTHLY_LIMIT');
ok('上月兑换不挡本月', points.proPointsRedeemGate(recWith([Date.parse('2026-11-15T12:00:00+08:00')]), now).ok);
ok('非Pro支出不计限兑', (() => { const r = recWith([]); r.earn.ledger = [{ at: now, kind: 'spend', delta: -500, balance: 0, note: '福利兑换 QFRemote 7日套餐' }]; return points.proPointsRedeemGate(r, now).ok; })());
const welfare = welfarePageHtml();
ok('福利中心有2000分换7天Pro入口', welfare.includes('data-redeem="pro7"') && welfare.includes('2000 积分兑换 7 天 Pro') && welfare.includes('每月限兑 1 次'));
const server = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
ok('管理员自封/自冻结拦截接线', server.includes('SELF_BAN_FORBIDDEN') && server.includes('不能封禁或冻结自己的账号'));
ok('邀请活动路由与活动已结束接线', server.includes("p === '/growth/activity'") && server.includes('活动已结束') && server.includes('QF_GROWTH_LAUNCHED'));
const home = fs.readFileSync(path.join(__dirname, 'home-page.js'), 'utf8');
ok('首页分开显示2+2合同名额和未核对的实际用量', home.includes('2 台电脑和合计 2 台移动设备') &&
  home.includes('正在核对设备名额') && !home.includes('电脑 0 / 2') && !home.includes('手机 0 / 1'));
const apple = fs.readFileSync(path.join(__dirname, '..', '..', 'AppleApp', 'Sources', 'AccountScreens.swift'), 'utf8');
ok('苹果端权益对比与三端定稿一致', apple.includes('普通与 Pro 权益对比') && apple.includes('不出售永久 Pro') && apple.includes('2000 积分可兑换 7 天 Pro'));
console.log('TOTAL', pass, 'PASS');
