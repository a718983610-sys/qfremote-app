'use strict';
/*
 * QFRemote 站长管理页（自包含单页，内联 CSS/JS，无外部资源）。
 * 冻结令牌：底 #FFFFFF、卡片白底圆角 14 发丝边 #E4E4E7、平涂黑白主色（重做 2026-11-14 A §3.0：主文 #111113、次文 #4B4B55、分割线 #E4E4E7）
 * #111113 按钮、#111113 标题、危险操作红色描边、行高不小于 44px。（2026-11-13 黑白化：品牌蓝 #2470E0 / 深蓝 #0B2B5B 退役；2026-11-14 按大肥鱼定夺 token 修订）
 * 注意：本文件是模板字符串，页内脚本一律用字符串拼接，不用模板字面量。
 */
function adminPageHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>站长管理 · QFRemote</title>
<style>
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#FFFFFF;color:#111113}
.wrap{max-width:860px;margin:0 auto;padding:22px 14px 48px}
h1{font-size:21px;color:#111113;margin:6px 2px 2px}
.sub{font-size:13px;color:#4B4B55;margin:0 2px 16px;line-height:1.7}
.card{background:#fff;border:1px solid #E4E4E7;border-radius:14px;padding:18px 16px;margin-bottom:16px}
.card h2{font-size:16px;color:#111113;margin:0 0 6px}
.card .hint{font-size:13px;color:#4B4B55;line-height:1.7;margin:0 0 10px}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:44px;padding:9px 0;border-top:1px solid #F0F0F2}
.row:first-of-type{border-top:0}
.who{flex:1 1 200px;min-width:170px}
.login{font-size:15px;font-weight:600;color:#111113;word-break:break-all}
.meta{font-size:12.5px;color:#4B4B55;line-height:1.65;word-break:break-all}
.tag{display:inline-block;font-size:11.5px;border:1px solid #E4E4E7;border-radius:6px;padding:1px 6px;margin-right:4px;color:#111113;background:#F7F7F8}
.tag.frozen{color:#DC2626;border-color:rgba(220,38,38,.35);background:rgba(220,38,38,.06)}
.tag.banned{color:#DC2626;border-color:rgba(220,38,38,.35);background:rgba(220,38,38,.06)}
.tag.owner{color:#111113;border-color:#E4E4E7;background:#F0F0F2}
.tag.test{color:#15803D;border-color:rgba(21,128,61,.35);background:rgba(21,128,61,.06)}
.btn{border:1px solid #111113;background:#111113;color:#fff;border-radius:9px;font-size:13.5px;min-height:44px;padding:8px 14px;cursor:pointer}
.btn.ghost{background:#fff;color:#111113}
.btn.danger{background:#fff;color:#DC2626;border-color:#DC2626}
.btn:disabled{opacity:.45;cursor:not-allowed}
.owner-row{opacity:.55}
.empty{font-size:14px;color:#4B4B55;line-height:1.8;padding:8px 0}
.appeal-heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.appeal-heading h2{margin:0}
.appeal-desc{font-size:13.5px;color:#111113;line-height:1.7;white-space:pre-wrap;word-break:break-all}
.modal-mask{position:fixed;inset:0;background:rgba(0,0,0,.56);/* 六项②：遮罩与主站 token --overlay-scrim 对齐 */display:none;align-items:center;justify-content:center;z-index:99;padding:16px}
.modal{background:#fff;border-radius:14px;max-width:92vw;width:440px;padding:22px 20px}
.modal h3{margin:0 0 8px;font-size:16px;color:#111113}
.modal p{font-size:14px;line-height:1.8;color:#111113;margin:6px 0}
#m-text{white-space:pre-line}
.modal input{box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:11px;font-size:15px;margin-top:8px;min-height:44px}
.modal .btns{display:flex;gap:8px;margin-top:16px}
.modal .btns .btn{flex:1}
.newpass{font-size:19px;font-weight:700;color:#111113;background:#F7F7F8;border:1px solid #E4E4E7;border-radius:9px;padding:12px;text-align:center;word-break:break-all;margin-top:10px}
.toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);background:#111113;color:#fff;font-size:14px;border-radius:9px;padding:11px 18px;display:none;z-index:100;max-width:90vw;text-align:center;line-height:1.6}
.stickyhead{position:sticky;top:0;z-index:60;background:#FFFFFF}
.stickyhead .in{max-width:860px;margin:0 auto;padding:10px 14px 2px}
.topbar{display:flex;align-items:center;gap:8px;padding:0 2px 6px}
.topbar .ttl{font-size:15px;font-weight:700;color:#111113}
.topbar .sp{flex:1}
a.btn{display:inline-flex;align-items:center;text-decoration:none}
.skip-view{position:fixed;left:12px;top:8px;transform:translateY(-150%);z-index:70}
.skip-view:focus{transform:none;outline:2px solid #111113;outline-offset:2px}
html{scroll-padding-bottom:12px}
.view h2[tabindex="-1"]:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:3px}
.adminnav{padding:8px 0 4px}
.adminnav a:focus-visible{outline:2px solid currentColor;outline-offset:-5px}
.adminnav a[aria-current]{text-decoration:underline;text-underline-offset:3px}
.adminnav .nrow{display:flex;gap:8px;overflow-x:auto;-webkit-overflow-scrolling:touch;padding-bottom:4px}
.adminnav a{flex:0 0 auto;max-width:100%;min-width:0;overflow-wrap:anywhere;display:inline-flex;align-items:center;gap:6px;border:1px solid #E4E4E7;background:#fff;color:#111113;border-radius:9px;font-size:13.5px;min-height:44px;padding:8px 13px;text-decoration:none}
.adminnav a.on{background:#111113;color:#fff}
.adminnav .cnt{min-width:20px;text-align:center;font-size:11.5px;line-height:1.6;border-radius:10px;padding:0 6px;background:#DC2626;color:#fff}
.adminnav a.on .cnt{background:#fff;color:#DC2626}
.profile-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:6px}
.profile-head h2{margin:0}
#profileAppeals .who{min-width:0;flex-basis:260px}
#profileAppeals .meta{margin-top:4px}
#profileAppeals .appeal-desc{margin-top:4px}
#profileAppeals .preview{display:inline-flex;align-items:center;min-height:44px;color:inherit;text-underline-offset:3px}
.view{display:none}
[data-view="growth"]{overflow-wrap:anywhere}
.view.on{display:block}
.fold-toggle{display:flex;width:100%;min-height:44px;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;scroll-margin-top:148px}
.fold-toggle:focus-visible{outline:2px solid currentColor;outline-offset:3px}
.fold-toggle .fold-title{min-width:0;overflow-wrap:anywhere}
.fold-toggle .foldchev{flex:none;font-size:13px;font-weight:400;color:#4B4B55}
.foldbody{display:none}
.foldbody.open{display:block}
#lic-devices-h{scroll-margin-top:148px}
#lic-devices .hint{margin:10px 0}
#lic-devices .row>*{min-width:0;max-width:100%;overflow-wrap:anywhere}
#lic-devices .row .btn{white-space:normal}
</style>
</head>
<body>
<button type="button" class="btn skip-view" id="skipView">跳到当前内容</button>
<div class="stickyhead"><div class="in">
  <div class="topbar"><a class="btn ghost" id="btnAdminBack" href="/">← 返回</a><span class="ttl">站长管理</span><span class="sp"></span><button class="btn ghost" id="btnExtLogout" type="button">退出站长管理</button></div>
  <nav class="adminnav" aria-label="站长管理"><div class="nrow">
    <a href="#users" data-nav="users">账号列表</a>
    <a href="#license" data-nav="license">密钥发放</a>
    <a href="#genkey" data-nav="genkey">生成密钥（不绑账号）</a>
    <a href="#orders" data-nav="orders">付款订单审核<span class="cnt" id="cnt-orders" style="display:none"></span></a>
    <a href="#profileAppeals" data-nav="profileAppeals">资料申诉<span class="cnt" id="cnt-profileAppeals" style="display:none"></span></a>
    <a href="#appeals" data-nav="appeals">登录申诉<span class="cnt" id="cnt-appeals" style="display:none"></span></a>
    <a href="#rebind" data-nav="rebind">换绑申诉<span class="cnt" id="cnt-rebind" style="display:none"></span></a>
    <a href="#bans" data-nav="bans">封禁台账</a>
    <a href="#devices" data-nav="devices">设备异常<span class="cnt" id="cnt-devices" style="display:none"></span></a>
    <a href="#support" data-nav="support">客服收件箱<span class="cnt" id="cnt-support" style="display:none"></span></a>
    <a href="#forum" data-nav="forum">论坛禁言<span class="cnt" id="cnt-forum" style="display:none"></span></a>
    <a href="#growth" data-nav="growth">邀请活动</a>
    <a href="#api" data-nav="api">站长 API</a>
  </div></nav>
  </div></div>
<div class="wrap">
  <h1>QFRemote 站长管理</h1>
  <p class="sub">这里只给站长本人使用。可以冻结、解封、重置密码、改名、封禁，以及处理登录申诉。</p>



  <section class="view" data-view="users">
  <div class="card" id="create-card">
    <h2>创建账号</h2>
    <p class="hint">站长手动开户：3 天试用以发放回执为准，仅限 Windows 和 Android 客户端。试用不含网页版远程控制，网页版远控须真实付费并具备有效授权。设备与权限请按分发规矩另行分配。站长创建不占注册名额、不计注册失败次数。账号须为字母与数字的组合、至少 8 位；密码至少 8 位。</p>
    <div class="row"><div class="who"><div class="meta">账号（登录名）</div><input id="create-user" type="text" autocomplete="off" style="box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:10px;font-size:15px;min-height:44px" placeholder="如 qfnew2510a"></div></div>
    <div class="row"><div class="who"><div class="meta">初始密码</div><input id="create-pass" type="password" autocomplete="new-password" style="box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:10px;font-size:15px;min-height:44px" placeholder="至少 8 位，创建后交付对方"></div></div>
    <label style="display:block;font-size:14px;line-height:2"><input type="checkbox" id="create-show"> 显示密码（交付前核对）</label>
    <div class="row"><div class="who"><div class="meta">显示名（可选）</div><input id="create-name" type="text" autocomplete="off" style="box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:10px;font-size:15px;min-height:44px" placeholder="不填则只显示账号名"></div></div>
    <button class="btn" id="create-btn" type="button">创建账号</button>
  </div>
  <div class="card">
    <h2>账号列表</h2>
    <p class="hint">冻结或封禁会限制账号使用，保留数据和申诉入口，不代表账号已删除。站长不能冻结或封禁自己的账号。</p>
    <div id="users"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="license">
  <div class="card">
    <h2>密钥发放</h2>
    <p class="hint">给账号发放密钥（入许可台账）。请按实际来源选择付费购买或免费发放。网页版远程控制须真实付费并具备有效授权；试用、赠送、活动发放和积分兑换不自动开通网页版远控。此处不设默认，选错会影响对方网页权益。</p>
    <div class="row"><div class="who"><div class="meta">账号（登录名）</div><input id="lic-user" type="text" style="box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:10px;font-size:15px;min-height:44px" placeholder="如 qflic2510a"></div></div>
    <div class="row"><div class="who"><div class="meta">套餐</div><select id="lic-plan" style="box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:10px;font-size:15px;min-height:44px"><option value="d30">QFRemote 30日套餐（9.9 元）</option><option value="d7">QFRemote 7日套餐（6 元）</option><option value="d1">QFRemote 1日套餐（2 元）</option></select></div></div>
    <div class="row"><div class="who"><div class="meta">来源（必选）</div>
      <label style="display:block;font-size:14px;line-height:2"><input type="radio" name="lic-source" value="paid"> 付费购买入账（网页版远控须有有效授权）</label>
      <label style="display:block;font-size:14px;line-height:2"><input type="radio" name="lic-source" value="free"> 免费发放（不自动开通网页版远控）</label>
      <label style="display:block;font-size:14px;line-height:2"><input type="checkbox" id="lic-activate-now" checked> 发放并立即激活（默认勾选，发放即开始计时；取消则未激活、用户兑换后起算）</label></div>
    <button class="btn" id="lic-issue-btn" type="button">发放密钥</button></div>
    <div id="lic-keys"><p class="empty">正在加载许可概览…</p></div>
  </div>
  <div class="card" id="genkey-card">
    <h2>生成密钥（不绑账号）</h2>
    <p class="hint">生成一把不绑定任何账号的密钥串：选套餐、选来源后点「生成密钥」，把完整串复制给对方即可。对方在「我的账户 · 兑换 KEY」处粘贴，或在登录拦截页粘贴提交，首个兑换的账号即为归属，兑换当时开始计时。请选择实际来源。生成密钥不等于开通网页版远控，须真实付费并具备有效授权。此处不设默认，选错会影响对方网页权益。</p>
    <div class="row"><div class="who"><div class="meta">套餐</div><select id="gen-plan" style="box-sizing:border-box;width:100%;border:1px solid #E4E4E7;border-radius:8px;padding:10px;font-size:15px;min-height:44px"><option value="d30">QFRemote 30日套餐（9.9 元）</option><option value="d7">QFRemote 7日套餐（6 元）</option><option value="d1">QFRemote 1日套餐（2 元）</option></select></div></div>
    <div class="row"><div class="who"><div class="meta">来源（必选）</div>
      <label style="display:block;font-size:14px;line-height:2"><input type="radio" name="gen-source" value="paid"> 付费购买入账（网页版远控须有有效授权）</label>
      <label style="display:block;font-size:14px;line-height:2"><input type="radio" name="gen-source" value="free"> 免费发放（不自动开通网页版远控）</label></div>
    <button class="btn" id="gen-btn" type="button">生成密钥</button></div>
    <div id="gen-result" style="display:none">
      <div class="meta" style="margin-top:12px">新生成的密钥串（完整串请复制后交付对方；下方生成记录中可再次查看）：</div>
      <div class="newpass" id="gen-str"></div>
      <div style="margin-top:10px"><button class="btn ghost" id="gen-copy" type="button">复制密钥串</button></div>
    </div>
    <h2 class="foldhead" id="gen-fold-head" style="margin-top:18px"><button type="button" class="fold-toggle" aria-expanded="false" aria-controls="gen-list"><span class="fold-title">生成记录<span id="gen-count"></span></span><span class="foldchev" aria-hidden="true">展开 ▾</span></button></h2>
    <div id="gen-list" class="foldbody" hidden><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="bans">
  <div class="card">
    <h2>封禁台账</h2>
    <div id="lic-bans"><p class="empty">正在加载…</p></div>
    <h2 style="margin-top:18px" id="lic-devices-h">设备异常待审（B6 新规）</h2>
    <button class="btn ghost" id="deviceReviewRefresh" type="button" disabled>刷新台账与队列</button>
    <div id="lic-devices" aria-busy="true"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="support">
  <div class="card">
    <h2>客服收件箱</h2>
    <p class="hint">智能客服转人工的工单在这里处理。回复后，用户会在客服会话中以「人工客服」的名义看到；关闭工单后，该会话结束转人工状态。工单数据由好友服务（8445）的客服模块提供，本页经同源 /support/api 调用。</p>
    <div id="supportInbox"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="appeals">
  <div class="card">
    <div class="appeal-heading"><h2>登录申诉待审</h2><button id="appealsRefresh" class="btn ghost" type="button" disabled>刷新申诉</button></div>
    <p class="hint">通过后，对方可在申诉进度页自行设置新密码；驳回须写明原因，对方可见。</p>
    <div id="appeals" aria-busy="true"><p class="empty">正在加载…</p></div>
    <h2 style="margin-top:18px">近期已处理</h2>
    <div id="appeals-done" aria-busy="true"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="rebind">
  <div class="card">
    <div class="appeal-heading"><h2>换绑申诉</h2><button id="rebindRefresh" class="btn ghost" type="button" disabled>刷新申诉</button></div>
    <p class="hint">带「换绑设备」标记的为换绑申诉：通过后立即执行换绑（同类旧设备解绑、新设备绑入）。驳回须写明原因，对方可见。</p>
    <div id="rebind-list" aria-busy="true"><p class="empty">正在加载…</p></div>
    <h2 style="margin-top:18px">近期已处理</h2>
    <div id="rebind-done" aria-busy="true"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="profileAppeals">
  <div class="card">
    <div class="profile-head">
      <h2>资料申诉待审</h2>
      <button class="btn ghost" type="button" id="profileRefresh" aria-controls="profileAppeals">刷新列表</button>
    </div>
    <p class="hint">昵称或头像被自动审核驳回后，用户可申诉一次。请先核对原文或原图，驳回理由会向用户展示。</p>
    <p class="hint" id="profileState" role="status">正在读取资料申诉…</p>
    <div id="profileAppeals"></div>
  </div>
  </section>

  <section class="view" data-view="orders">
  <div class="card">
    <h2>付款订单审核</h2>
    <p class="hint">截图审核付款：一审（助手或此处）核对收款人、金额与套餐、订单号齐全，通过只记核对通过、等待到账确认，台账匹配或确认到账后队列发钥；二审由站长核对实际到账，通过结案；确认假图点「判假封禁」将封禁该账号并回收密钥。订单号一号一钥，台账永久保留。</p>
    <div id="payOrders"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="forum">
  <div class="card">
    <h2>论坛禁言管理</h2>
    <p class="hint">与论坛同一队列同一数据源。解除禁言只清禁言状态，30 天内驳回计数保留，再被驳回梯度会重新禁言；账号解封不自动清除论坛禁言。待审帖子与评论请在论坛审核队列处理。</p>
    <div class="row" style="border:0">
      <span class="who meta" id="forumMuteState" role="status" aria-live="polite" aria-atomic="true"></span>
      <button id="forumMuteRefresh" type="button" class="btn ghost" aria-controls="forumMute">刷新名单</button>
    </div>
    <div id="forumMute" aria-busy="true"></div>
  </div>
  </section>

  <section class="view" data-view="growth">
  <div class="card">
    <h2>邀请活动（只读总览）</h2>
    <p class="hint">活动状态、邀请关系、待审与官方邀请码的只读总览，数据来自既有站长接口 /admin/api/growth/overview。关系判定、终审、处罚与官方码创建/停用不在本页操作，避免误触；须走既有裁决通道并留痕。</p>
    <button type="button" id="growthRefresh" class="btn ghost" aria-controls="growthAdmin">刷新活动总览</button>
    <p id="growthReadState" class="meta" role="status" aria-atomic="true" tabindex="-1"></p>
    <div id="growthAdmin" aria-busy="true"><p class="empty">正在加载…</p></div>
  </div>
  </section>

  <section class="view" data-view="api">
  <div class="card">
    <h2>站长 API</h2>
    <p class="hint">助手专用事件接口：全部审核队列（订单/申诉/换绑/设备异常/论坛/客服）统一入队，助手凭令牌拉取并回写裁定（留痕「助手接口」）。令牌只存哈希；明文仅在生成时写入服务器文件供助手经 SSH 自取，本页不显示明文。</p>
    <div id="assistantApi"><p class="empty">正在加载…</p></div>
  </div>
  </section>
</div>

<div class="modal-mask" id="mask">
  <div class="modal">
    <h3 id="m-title">请确认</h3>
    <p id="m-text"></p>
    <input id="m-input" type="text" style="display:none">
    <div class="newpass" id="m-pass" style="display:none"></div>
    <div class="btns">
      <button class="btn ghost" id="m-cancel" type="button">取消</button>
      <button class="btn" id="m-ok" type="button">确定</button>
    </div>
  </div>
</div>
<div class="toast" id="toast"></div>

<script>
var $ = function(id){ return document.getElementById(id); };
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
var toastTimer = null;
function toast(msg){ var t = $('toast'); t.textContent = msg; t.style.display = 'block'; if (toastTimer) clearTimeout(toastTimer); toastTimer = setTimeout(function(){ t.style.display = 'none'; }, 4200); }
/* 站长管理加载超时（2026-11-13 修）：原 api() 无超时、无重试——fetch 一旦
   挂起（弱网、服务端校验抖动），全部「正在加载…」占位符永久残留，无报错
   无重试入口，站长真机 iPhone 实证卡死即此状。现 30 秒超时（与控制台
   app.js API_TIMEOUT_MS 同值；服务端无本站会话时 MC 校验最长约 2×8 秒，
   30 秒可覆盖），超时按 {ok:false} 回落到各加载器的失败分支显示并可重试。 */
var API_TIMEOUT_MS = 30000;
function api(path, body){
  var opt = { method: body ? 'POST' : 'GET', cache: 'no-store', headers: { 'Content-Type': 'application/json' } };
  if (body) opt.body = JSON.stringify(body);
  var timer;
  if (typeof AbortController === 'function') {
    var ctl = new AbortController();
    opt.signal = ctl.signal;
    timer = setTimeout(function(){ ctl.abort(); }, API_TIMEOUT_MS);
  }
  function unconfirmed(){
    return { ok:false, msg:body ? '未收到有效操作回执，请先核对最新状态，不要重复提交。' : '数据暂时无法确认，请重新加载。' };
  }
  // 内容读完才结束计时。失败 HTTP 不能靠正文 ok:true 翻成成功；
  // 也不把字符串 "false" 或缺失的 ok 当成可信的空列表。
  return fetch(path, opt).then(function(r){
    return r.json().then(function(data){
      if (r.redirected || !data || typeof data.ok !== 'boolean') return unconfirmed();
      if (r.status === 200 || (!data.ok && r.status >= 400 && r.status < 500)) return data;
      return unconfirmed();
    });
  }).catch(function(e){
    if (e && e.name === 'AbortError') return { ok:false, timeout:true, msg:body ? '操作超时，请先核对结果，不要重复提交。' : '请求超时（30 秒无响应），请检查网络后重试。' };
    return unconfirmed();
  }).then(function(result){ clearTimeout(timer); return result; });
}
function isCount(n){ return Number.isSafeInteger(n) && n >= 0; }
/* 失败盒：替换占位符为错误文案＋「重新加载」按钮（点按重跑对应加载器）。
   凡一处接口带多个显示区，失败时须全部写掉，不许留兄弟区继续「正在加载…」。 */
function failBox(id, msg, retryFn){
  var box = $(id);
  if (!box) return;
  box.innerHTML = '<p class="empty">' + esc(msg) + '</p><button class="btn ghost" type="button">重新加载</button>';
  var b = box.querySelector('button');
  if (b) b.onclick = retryFn;
}
var modalCb = null;
var modalValidate = null;
function showModal(title, text, opt){
  opt = opt || {};
  $('m-title').textContent = title;
  $('m-text').textContent = text;
  var inp = $('m-input'); inp.style.display = opt.input ? 'block' : 'none'; inp.value = opt.inputValue || ''; inp.placeholder = opt.inputPlaceholder || '';
  var pw = $('m-pass'); if (opt.passText) { pw.style.display = 'block'; pw.textContent = opt.passText; } else { pw.style.display = 'none'; pw.textContent = ''; }
  $('m-cancel').textContent = opt.cancelText || '取消';
  $('m-ok').textContent = opt.okText || '确定';
  $('m-ok').style.display = opt.hideOk ? 'none' : 'block';
  modalCb = opt.onOk || null;
  modalValidate = (typeof opt.validate === 'function') ? opt.validate : null;
  $('mask').style.display = 'flex';
  if (opt.input) setTimeout(function(){ inp.focus(); }, 60);
}
function hideModal(){ $('mask').style.display = 'none'; modalCb = null; modalValidate = null; }
$('m-cancel').onclick = hideModal;
$('m-ok').onclick = function(){ var cb = modalCb; var v = $('m-input').value; if (modalValidate) { var err = modalValidate(v); if (err) { toast(err); return; } } hideModal(); if (cb) cb(v); };

function setPill(view, n){
  var el = $('cnt-' + view);
  if (!el) return;
  if (n > 0) { el.textContent = n; el.style.display = 'inline-block'; }
  else { el.style.display = 'none'; el.textContent = ''; }
}

var RESTART_NOTE = '操作时服务器将短暂重启数秒，期间所有人将断线并自动重连，请确认当前可以操作。';
var RESTART_NOTE_MAY = '该操作通常即时生效；如遇在线通道不可用，服务器可能短暂重启数秒，期间所有人将断线并自动重连。';

function userRow(u){
  var tags = '';
  if (u.isOwner) tags += '<span class="tag owner">站长本人</span>';
  if (u.testMark) tags += '<span class="tag test">测试</span>';
  if (u.frozen || u.licFrozen) tags += '<span class="tag frozen">已冻结</span>';
  if (u.banned || u.licBanned) tags += '<span class="tag banned">已封禁</span>';
  if (!u.exists) tags += '<span class="tag">仅有台账记录，删除状态未确认</span>';
  var meta = [];
  if (u.nickname) meta.push('昵称：' + esc(u.nickname));
  var thumb = u.hasAvatar ? '<img alt=\"\" src=\"/profile/' + encodeURIComponent(u.login) + '/avatar?v=' + (u.avatarUpdatedAt || 0) + '\" style=\"width:30px;height:30px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:8px\" onerror=\"this.style.display=\\'none\\'\">' : '';
  if (u.displayName && u.displayName !== u.login) meta.push('显示名：' + esc(u.displayName));
  if (u.label) meta.push('称呼：' + esc(u.label));
  if (u.template) meta.push('模板：' + esc(u.template));
  meta.push('已改名 ' + (u.renameCount || 0) + ' 次');
  var btns = '';
  var bannedAny = !!(u.licBanned || u.banned);
  if (!u.exists) {
    // 台账独有行：账号库已无此人，其余操作都无对象；但许可/账号台账
    // 仍有限制在身时给真「解封账号」钮（服务端按账号解封已放行此
    // 情形：全清许可记录＋清残留标记），不再是点不动的死行。
    if (bannedAny || u.licFrozen || u.frozen) {
      btns = '<button class="btn" data-act="unban" data-u="' + esc(u.login) + '" data-cnt="' + (u.activeBanCount || 0) + '">解封账号</button>';
    } else {
      btns = '<button class="btn ghost" disabled>不可操作</button>';
    }
  } else {
    // 对齐 W-058：后台明确拒绝自封、自冻，其他既有操作仍由服务端逐项判定。
    // 解封与封禁同排同位（2026-10-26 站长亲令）：有生效封禁（许可口径
    // licBanned，或 mcdb 旧旗 banned 残留）→行首位「解封账号」；有冻结
    // （MC bit 或许可冻结类）→「解冻」；两者都有→两个都在；干净账号
    // 维持「冻结／封禁」。
    var frozenAny = !!(u.frozen || u.licFrozen);
    if (bannedAny) {
      btns += '<button class="btn" data-act="unban" data-u="' + esc(u.login) + '" data-cnt="' + (u.activeBanCount || 0) + '">解封账号</button>';
      if (frozenAny) btns += '<button class="btn ghost" data-act="unfreeze" data-u="' + esc(u.login) + '">解冻</button>';
    } else if (frozenAny) {
      btns += '<button class="btn" data-act="unfreeze" data-u="' + esc(u.login) + '">解冻</button>';
    } else if (!u.isOwner) {
      btns += '<button class="btn ghost" data-act="freeze" data-u="' + esc(u.login) + '">冻结</button>';
    }
    btns += '<button class="btn ghost" data-act="resetpass" data-u="' + esc(u.login) + '">重置密码</button>';
    btns += '<button class="btn ghost" data-act="rename" data-u="' + esc(u.login) + '">改名</button>';
    btns += '<button class="btn ghost" data-act="reset-nickname" data-u="' + esc(u.login) + '">重置昵称</button>';
    btns += '<button class="btn ghost" data-act="reset-avatar" data-u="' + esc(u.login) + '">删除头像</button>';
    // P6-GK3：收回密钥（不可恢复，危险钮）；名下无在效钥时置灰（服务端 liveKeyCount）
    if (u.liveKeyCount > 0) btns += '<button class="btn danger" data-act="reclaim" data-u="' + esc(u.login) + '">收回密钥</button>';
    else btns += '<button class="btn ghost" disabled>收回密钥</button>';
    if (!u.isOwner && !bannedAny) btns += '<button class="btn danger" data-act="ban" data-u="' + esc(u.login) + '">封禁</button>';
  }
  return '<div class="row' + (u.isOwner ? ' owner-row' : '') + '"><div class="who">' + thumb + '<div class="login">' + esc(u.login) + '</div>'
    + '<div class="meta">' + tags + (meta.length ? '<br>' + meta.join(' · ') : '') + '</div></div>' + btns + '</div>';
}

var usersRequest = 0;
function loadUsers(){
  var request = ++usersRequest;
  $('users').innerHTML = '<p class="empty" role="status">正在核对账号列表…</p>';
  api('/admin/api/users').then(function(r){
    if (request !== usersRequest) return;
    if (!r.ok) { failBox('users', r.msg || '加载失败。', loadUsers); return; }
    if (!Array.isArray(r.users) || !r.users.every(function(u){
      return u && typeof u.login === 'string' && u.login.trim() && typeof u.exists === 'boolean'
        && typeof u.isOwner === 'boolean' && typeof u.banned === 'boolean' && typeof u.frozen === 'boolean'
        && typeof u.licBanned === 'boolean' && typeof u.licFrozen === 'boolean';
    })) { failBox('users', '账号列表返回的数据格式不正确，请重新加载。', loadUsers); return; }
    if (!r.users.length) { $('users').innerHTML = '<p class="empty">暂时没有账号。</p>'; return; }
    $('users').innerHTML = r.users.map(userRow).join('');
    var btns = document.querySelectorAll('#users button[data-act]');
    for (var i = 0; i < btns.length; i++) btns[i].onclick = onUserAction;
  }).catch(function(){ if (request === usersRequest) failBox('users', '加载失败，请刷新页面重试。', loadUsers); });
}

function onUserAction(){
  var act = this.getAttribute('data-act'), u = this.getAttribute('data-u');
  if (act === 'rename') {
    showModal('给账号改名', '为「' + u + '」设置新的登录名。修改后对方须使用新名字登录，密码不变。' + RESTART_NOTE, {
      input: true, inputPlaceholder: '新登录名（小写字母、数字、点、横线、下划线，3 到 32 位）', okText: '确认改名',
      validate: function(v){ if (!String(v || '').trim()) return '请先填写新登录名。'; },
      onOk: function(v){
        var nn = String(v || '').trim();
        if (!nn) { toast('请先填写新登录名。'); return; }
        doOp('/admin/api/rename', { username: u, newName: nn });
      }
    });
    return;
  }
  if (act === 'reclaim') {
    // P6-GK3：先拉名下密钥清单，确认框逐把列明再确认（不可恢复，全程留痕）
    api('/admin/api/license/reclaim-preview', { username: u }).then(function(r){
      if (!r.ok) { showModal('操作未成功', r.msg || '读取密钥列表失败，请稍后再试。', { okText: '知道了', cancelText: '关闭' }); return; }
      var live = r.keys.filter(function(k){ return k.reclaimable; });
      if (!live.length) { showModal('收回密钥', '「' + u + '」名下当前没有可收回的密钥。', { okText: '知道了', cancelText: '关闭' }); loadUsers(); return; }
      var lines = live.map(function(k, i){
        var s = (i + 1) + '. ' + k.masked + ' · ' + k.planName + ' · 来源：' + (k.source === 'paid' ? '付费购买入账' : ((k.source === 'points' || (k.source === 'free' && k.sourceNote === '积分兑换（免费）')) ? '积分兑换' : '免费发放')) + ' · ' + k.statusText;
        if (k.expiresMs) s += '\\n    到期：' + fmtTime(k.expiresMs);
        else if (k.remainText) s += '\\n    ' + k.remainText;
        if (k.slots && (k.slots.pc || k.slots.mobile)) s += '\\n    已绑定：电脑 ' + k.slots.pc + ' 台、手机 ' + k.slots.mobile + ' 台（收回后全部释放）';
        return s;
      });
      var dead = r.keys.length - live.length;
      var text = '将收回「' + u + '」名下的全部密钥（共 ' + live.length + ' 把）：\\n' + lines.join('\\n')
        + (dead ? '\\n（另有 ' + dead + ' 把密钥已失效，不在本次收回范围。）' : '')
        + '\\n\\n收回后：以上密钥立即失效，绑定的设备名额全部释放，网页版随之关闭，账号回到未激活状态。\\n收回不可恢复，密钥串将归档、永不再用。账号本身不会被冻结，仍可登录并重新购买。';
      showModal('收回密钥', text, { okText: '确认收回', onOk: function(){
        api('/admin/api/license/reclaim', { username: u }).then(function(r2){
          if (!r2.ok) { showModal('操作未成功', r2.msg || '收回未成功，请稍后再试。', { okText: '知道了', cancelText: '关闭' }); return; }
          toast(r2.msg || '已收回。');
          loadUsers(); loadLicense();
        }).catch(function(){ showModal('操作未成功', '网络连接异常，请稍后再试。', { okText: '知道了', cancelText: '关闭' }); });
      }});
    }).catch(function(){ showModal('操作未成功', '网络连接异常，请稍后再试。', { okText: '知道了', cancelText: '关闭' }); });
    return;
  }
  if (act === 'unban') {
    // 弹窗明写目标账号与将解除的条数（条数由服务端 buildUsersList 按
    // 许可台账实时计算，随行数据 data-cnt 带入），回执由服务端明写
    // 实际解除条数。
    var cnt = parseInt(this.getAttribute('data-cnt') || '0', 10);
    showModal('解封账号', '确定要解封「' + u + '」吗？' + (cnt > 0 ? '将一次解除该账号全部 ' + cnt + ' 条生效中的封禁（含恢复被回收的密钥），解封后对方可立即正常登录。' : '将一次解除该账号全部生效中的封禁（含恢复被回收的密钥），解封后对方可立即正常登录。') + RESTART_NOTE_MAY, {
      okText: '确认解封',
      onOk: function(){ doOp('/admin/api/license/unban-account', { username: u }); }
    });
    return;
  }
  if (act === 'reset-nickname' || act === 'reset-avatar') {
    var isNick = act === 'reset-nickname';
    showModal(isNick ? '重置昵称' : '删除头像', '确定要把「' + u + '」的' + (isNick ? '昵称重置为默认（显示账号名）' : '头像删除（恢复默认占位）') + '吗？该操作立即生效。', { okText: '确定', onOk: function(){ doOp('/admin/api/profile-reset', isNick ? { username: u, resetNickname: true } : { username: u, resetAvatar: true }); } });
    return;
  }
  var titles = { freeze: '冻结账号', unfreeze: '解冻账号', resetpass: '重置密码', ban: '封禁账号' };
  var texts = {
    freeze: '确定要冻结「' + u + '」吗？冻结后账号使用受限，数据和申诉入口保留。' + RESTART_NOTE_MAY,
    unfreeze: '确定要解冻「' + u + '」吗？解冻后对方可正常登录；若该账号还有生效中的封禁，将一并解除。' + RESTART_NOTE_MAY,
    resetpass: '确定要给「' + u + '」重置密码吗？会生成一个新密码，只显示一次，请转发给对方。' + RESTART_NOTE,
    ban: '封禁将限制「' + u + '」的账号使用，保留数据和申诉入口，不会删除账号。确定要封禁吗？' + RESTART_NOTE_MAY
  };
  showModal(titles[act], texts[act], { okText: '确定', onOk: function(){ doOp('/admin/api/' + act, { username: u }); } });
}

function doOp(path, body){
  toast('正在处理，请稍等…');
  api(path, body).then(function(r){
    if (!r.ok) { showModal('操作未成功', r.msg || '操作未成功，请稍后再试。', { hideOk: false, okText: '知道了', cancelText: '关闭' }); return; }
    if (r.newPassword) {
      showModal('新密码已生成', '这是「' + body.username + '」的新密码，只显示这一次，请复制后转发给对方，对方登录后可以自己再改。', { passText: r.newPassword, okText: '我已复制', cancelText: '关闭' });
    } else {
      toast(r.msg || '操作完成。');
    }
    loadUsers();
  }).catch(function(){ showModal('操作未成功', '网络连接异常，请稍后再试。', { okText: '知道了', cancelText: '关闭' }); });
}

function fmtTime(ts){
  if (!ts) return '';
  try { return new Date(ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }); } catch (e) { return ''; }
}
// V2 §5.2：datetime-local 输入框的值（本地时间 YYYY-MM-DDTHH:mm），到账时间默认
// 买家提交截图的时间（付款在提交前，服务端在 24 小时窗口内校验），站长可改。
function fmtLocalInput(ts){
  if (!ts) return '';
  try { var d = new Date(ts); function p(n){ return (n < 10 ? '0' : '') + n; } return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); } catch (e) { return ''; }
}
// ===== 状态代码 → 中文展示（P11-08，DeepSeek 成稿；仅显示层，查不到原样兜底） =====
var TXT_LIFE = { unactivated: '未激活', activated: '已激活', expired: '已过期', revoked: '已收回' };
var TXT_LINK = { normal: '正常', frozen: '已冻结', banned: '已封禁' };
var TXT_TIMING = { none: '不计时', active: '计时中', paused: '已暂停', exhausted: '已走完' };
var TXT_BAN_TARGET = { account: '账号', device: '设备' };
var TXT_BAN_STATUS = { active: '生效中', lifted: '已解除', expired: '已失效', purged: '已清除' };
var TXT_RV_STATUS = { pending: '待审核', closed: '已处理' };
var TXT_RV_DECISION = { violation: '违规成立', dismissed: '不成立', escalate: '转站长' };
var TXT_CHANNEL = { android: '安卓', windows: '电脑版', web: '网页版' };
var TXT_APPEAL_STATUS = { pending: '处理中', approved: '已通过', rejected: '已驳回', done: '已通过并改密' };
var TXT_RESULT = { 'approve': '通过', 'reject': '驳回', 'review1-approve': '一审通过', 'review1-reject': '一审驳回', 'override-approve': '改判通过', 'override-reject': '改判驳回', 'b1-approve': 'B1申诉通过', 'b1-reject': 'B1申诉驳回', 'release': '已放行', 'violation': '违规成立', 'dismissed': '不成立', 'escalate': '转站长', 'closed': '已关闭', 'replied': '已回复' };
function adminLabel(map, code) {
  if (code === null || code === undefined) return code;
  if (Object.prototype.hasOwnProperty.call(map, code)) return map[code];
  return code;
}
function appealRow(a, pending){
  var h = '<div class="row"><div class="who"><div class="login">' + esc(a.username || '') + (a.type === 'rebind' ? ' <span class="tag owner">换绑设备</span>' : '') + '</div>'
    + '<div class="meta">' + (a.email ? '联系邮箱：' + esc(a.email) + '<br>' : '') + '提交时间：' + esc(fmtTime(a.createdAt)) + '</div>'
    + (a.type === 'rebind' ? '<div class="meta">换绑槽位：' + (a.platform === 'mobile' ? '手机' : '电脑') + ' · 提交通道：' + esc(adminLabel(TXT_CHANNEL, a.channel || '')) + '<br>旧设备码（哈希前 12 位）：' + esc(String(a.oldDeviceCode || '').slice(0, 12)) + '<br>新设备码（哈希前 12 位）：' + esc(String(a.newDeviceCodeHash || '').slice(0, 12)) + '</div>' : '')
    + (pending ? '' : '<div class="meta">' + (a.decidedAt ? '处理时间：' + esc(fmtTime(a.decidedAt)) :
        a.doneAt ? '完成时间：' + esc(fmtTime(a.doneAt)) + '（未记录裁定时间）' : '处理时间未记录，按提交时间排序。') + '</div>')
    + (a.executionNote ? '<div class="meta" style="color:#DC2626">审核备注：' + esc(a.executionNote) + '</div>' : '')
    + (a.desc ? '<div class="appeal-desc">' + esc(a.desc) + '</div>' : '')
    + (a.reasonCode ? '<div class="meta">事由：' + esc(a.reasonCode) + ' · 申诉编号：' + esc(a.id || '') + '</div>' : '') + '</div>';
  if (pending) {
    h += '<button class="btn" data-appeal-act="approve" data-u="' + esc(a.username || '') + '" data-id="' + esc(a.id || '') + '" data-rc="' + esc(a.reasonCode || '') + '">通过</button>'
      + '<button class="btn danger" data-appeal-act="reject" data-u="' + esc(a.username || '') + '" data-id="' + esc(a.id || '') + '" data-rc="' + esc(a.reasonCode || '') + '">驳回</button>';
  } else {
    h += '<span class="tag">' + esc(adminLabel(TXT_APPEAL_STATUS, a.status)) + '</span>';
    // #38：统一申诉（带编号与事由）已裁定后站长可改判；B1 改密闭环不在此列。
    if (a.id && a.reasonCode && (a.status === 'approved' || a.status === 'rejected')) {
      if (a.status === 'approved') h += ' <button class="btn danger" data-appeal-override="reject" data-u="' + esc(a.username || '') + '" data-id="' + esc(a.id || '') + '">改判驳回</button>';
      else h += ' <button class="btn" data-appeal-override="approve" data-u="' + esc(a.username || '') + '" data-id="' + esc(a.id || '') + '">改判通过</button>';
    }
  }
  return h + '</div>';
}
// pendingAppeals 返回 nickname / category；详情接口才另有 snapshotText。
// 快照缺失不等于一条空昵称，也不能把未知类型归作昵称。
function profileAppealRow(a){
  var avatar = a.kind === 'avatar';
  var nick = a.nickname == null ? a.snapshotText : a.nickname;
  var readable = avatar ? a.hasSnapshot === true :
    typeof nick === 'string' && nick.trim() && (a.snapshotText == null || a.snapshotText === nick);
  var content = !readable ? (avatar ? '头像原图暂不可用' : '昵称原文暂无法确认') :
    avatar ? '<a class="preview" href="/admin/api/profile-mod/' + encodeURIComponent(a.id) + '/snapshot" target="_blank" rel="noopener">看原图</a>'
      : '「' + esc(nick) + '」';
  var h = '<div class="row"><div class="who"><div class="login">' + esc(a.username) + ' · ' + (avatar ? '头像' : '昵称') + '申诉</div>'
    + '<div class="meta">' + esc(a.id) + ' · 申诉时间：' + esc(fmtTime(a.appealedAt) || '未提供') + '</div>'
    + '<div class="appeal-desc">提交内容：' + content + '</div>'
    + '<div class="meta">驳回类别：' + esc(a.category || '未提供') + '</div>'
    + (a.appealNote ? '<div class="appeal-desc">申诉说明：' + esc(a.appealNote) + '</div>' : '') + '</div>';
  if (!readable) return h + '<span class="tag">请刷新后核对原件</span></div>';
  return h + '<button class="btn" data-pmappeal-act="approve" data-id="' + esc(a.id) + '">通过</button>'
    + '<button class="btn danger" data-pmappeal-act="reject" data-id="' + esc(a.id) + '">驳回</button></div>';
}
function validProfileAppeals(list){
  var seen = new Set();
  return Array.isArray(list) && list.length <= 50 && list.every(function(a){
    if (!a || typeof a.id !== 'string' || !a.id.trim() || seen.has(a.id)
        || typeof a.username !== 'string' || !a.username.trim()
        || (a.kind !== 'nickname' && a.kind !== 'avatar')
        || a.status !== 'rejected' || a.appealStatus !== 'pending'
        || (a.category != null && typeof a.category !== 'string')
        || (a.appealNote != null && typeof a.appealNote !== 'string')
        || (a.appealedAt != null && (!Number.isSafeInteger(a.appealedAt) || a.appealedAt <= 0 || a.appealedAt > 8640000000000000))) return false;
    seen.add(a.id);
    return true;
  });
}
var profileRead = 0;
var profileController;
async function loadProfileAppeals(){
  var request = ++profileRead;
  if (profileController) profileController.abort();
  var ctl = profileController = typeof AbortController === 'function' ? new AbortController() : null;
  var box = $('profileAppeals'), state = $('profileState'), refresh = $('profileRefresh');
  setPill('profileAppeals', 0);
  box.textContent = '';
  state.textContent = '正在读取资料申诉…';
  refresh.textContent = '刷新列表';
  // 超时覆盖正文读取；旧请求即使延迟返回也不替换新列表。
  var timer;
  try {
    var deadline = new Promise(function(_, reject){
      timer = setTimeout(function(){ reject(new Error('timeout')); if (ctl) ctl.abort(); }, API_TIMEOUT_MS);
    });
    var result = fetch('/admin/api/profile-appeals', { cache: 'no-store', signal: ctl ? ctl.signal : undefined }).then(function(res){
      if (res.status !== 200 || res.redirected) throw new Error('unconfirmed');
      return res.json();
    });
    var r = await Promise.race([result, deadline]);
    if (request !== profileRead) return;
    if (!r || r.ok !== true || !validProfileAppeals(r.appeals)) throw new Error('unconfirmed');
    var n = r.appeals.length;
    box.innerHTML = r.appeals.map(profileAppealRow).join('');
    var btns = box.querySelectorAll('button[data-pmappeal-act]');
    for (var i = 0; i < btns.length; i++) btns[i].onclick = onProfileAppealDecide;
    state.textContent = !n ? '现在没有待审的资料申诉。' : n === 50 ? '按申诉时间显示前 50 条，处理后请刷新。' : '待审 ' + n + ' 条，最早的申诉排在前面。';
    setPill('profileAppeals', n);
    if (n === 50) $('cnt-profileAppeals').textContent = '50+';
  } catch (e) {
    if (request !== profileRead) return;
    box.textContent = '';
    state.textContent = e.message === 'timeout' ? '资料申诉读取超时，请重试。' : '资料申诉列表暂时无法确认，请重新加载。';
    refresh.textContent = '重新加载';
  } finally {
    clearTimeout(timer);
    if (request === profileRead) profileController = null;
  }
}
$('profileRefresh').onclick = loadProfileAppeals;
function onProfileAppealDecide(){
  var act = this.getAttribute('data-pmappeal-act'), id = this.getAttribute('data-id');
  if (act === 'approve') {
    showModal('通过资料申诉', '通过后，用户提交的昵称或头像将立即生效。', { okText: '确认通过', onOk: function(){
      api('/admin/api/profile-appeals/decide', { id: id, action: 'approve' }).then(function(r){ toast(r.msg || (r.ok ? '已通过。' : '操作未成功。')); loadProfileAppeals(); loadUsers(); });
    } });
    return;
  }
  showModal('驳回资料申诉', '驳回须写明原因，用户可见。', { input: true, inputPlaceholder: '驳回原因', okText: '确认驳回', onOk: function(v){
    var reason = String(v || '').trim();
    if (!reason) { toast('驳回申诉要写明理由。'); return; }
    api('/admin/api/profile-appeals/decide', { id: id, action: 'reject', reason: reason }).then(function(r){ toast(r.msg || (r.ok ? '已驳回。' : '操作未成功。')); loadProfileAppeals(); });
  } });
}

// 四个列表来自同一快照。刷新时撤下旧行，任一栏都可以直接重试。
var appealReadId = 0;
function appealState(busy, message){
  ['appeals','appeals-done','rebind-list','rebind-done'].forEach(function(id){
    var box = $(id);
    box.setAttribute('aria-busy', String(busy));
    if (message) box.innerHTML = '<p role="status" class="empty">' + esc(message) + '</p>';
  });
  ['appeals','rebind'].forEach(function(tab){
    var button = $(tab + 'Refresh');
    button.disabled = busy;
    button.textContent = busy ? '正在加载…' : message ? '重新加载' : '刷新申诉';
    if (message) setPill(tab,0);
  });
}
function appealsFail(msg){ appealState(false,msg); }
function validAppealHistory(r){
  if (!r.history || !r.history.login || !r.history.rebind) return false;
  var seen = new Set();
  function stamp(t){ return Number.isSafeInteger(t) && t > 0 && t <= 8640000000000000; }
  function rows(list,pending){
    return list.every(function(a){
      if (!a || typeof a.username !== 'string' || !a.username.trim() ||
          typeof a.id !== 'string' || typeof a.reasonCode !== 'string' || typeof a.type !== 'string' ||
          (a.reasonCode && !a.id.trim()) || (a.id && seen.has(a.id)) || !stamp(a.createdAt) ||
          (a.decidedAt !== null && !stamp(a.decidedAt)) || (a.doneAt !== null && !stamp(a.doneAt)) ||
          (pending && a.decidedAt) || (a.doneAt && a.status !== 'done') ||
          (a.type === 'rebind') !== (a.reasonCode === 'REBIND') ||
          (a.type === 'rebind' && ['pc','mobile'].indexOf(a.platform) < 0)) return false;
      if (a.id) seen.add(a.id);
      return pending ? a.status === 'pending' : ['approved','rejected','done'].indexOf(a.status) >= 0;
    });
  }
  return rows(r.pending,true) && rows(r.recent,false);
}
function appealHistory(rows,info,count,empty){
  if (!Number.isSafeInteger(info.closed) || info.closed < 0 || info.pending !== count ||
      rows.length !== Math.min(20,info.closed)) throw new Error('history');
  if (!rows.length) return '<p class="empty">' + empty + '</p>';
  return '<p class="hint" role="status">已处理 ' + info.closed + ' 条 · 最近显示 ' + rows.length + ' 条</p>' +
    rows.map(function(a){ return appealRow(a,false); }).join('');
}
$('appealsRefresh').onclick = $('rebindRefresh').onclick = loadAppeals;
window.addEventListener('pagehide',function(){ ++appealReadId; appealState(true,'正在加载…'); });
window.addEventListener('pageshow',function(e){ if (e.persisted) loadAppeals(); });
function loadAppeals(){
  var request = ++appealReadId, timer;
  appealState(true,'正在加载…');
  var ctl = typeof AbortController === 'function' ? new AbortController() : null;
  var deadline = new Promise(function(_,reject){
    timer = setTimeout(function(){ reject(new Error('timeout')); if (ctl) ctl.abort(); },API_TIMEOUT_MS);
  });
  var read = fetch('/admin/api/appeals?history=split',{cache:'no-store',signal:ctl ? ctl.signal : undefined}).then(function(res){
    if (res.status !== 200 || res.redirected) throw new Error('http');
    return res.json();
  });
  return Promise.race([read,deadline]).then(function(r){
    if (request !== appealReadId) return;
    if (!r || r.ok !== true) r = { ok:false, msg:'申诉列表暂时无法确认，请重新加载。' };
    if (!r.ok) { appealsFail(r.msg || '加载失败。'); return; }
    if (!Array.isArray(r.pending) || !Array.isArray(r.recent)
        || !r.pending.every(function(a){ return a && a.status === 'pending' && typeof a.username === 'string' && a.username.trim(); })
        || !r.recent.every(function(a){ return a && ['approved','rejected','done'].indexOf(a.status) >= 0 && typeof a.username === 'string' && a.username.trim(); })) { appealsFail('申诉返回的数据格式不正确，请重新加载。'); return; }
    var pendLogin = r.pending.filter(function(a){ return a.type !== 'rebind'; });
    var pendRebind = r.pending.filter(function(a){ return a.type === 'rebind'; });
    var doneLogin = r.recent.filter(function(a){ return a.type !== 'rebind'; });
    var doneRebind = r.recent.filter(function(a){ return a.type === 'rebind'; });
    if (!validAppealHistory(r)) throw new Error('unconfirmed');
    $('appeals').innerHTML = pendLogin.length ? pendLogin.map(function(a){ return appealRow(a, true); }).join('') : '<p class="empty">现在没有待审的申诉。</p>';
    $('appeals-done').innerHTML = appealHistory(doneLogin,r.history.login,pendLogin.length,'暂时没有已处理的申诉。');
    $('rebind-list').innerHTML = pendRebind.length ? pendRebind.map(function(a){ return appealRow(a, true); }).join('') : '<p class="empty">现在没有待审的换绑申诉。</p>';
    $('rebind-done').innerHTML = appealHistory(doneRebind,r.history.rebind,pendRebind.length,'暂时没有已处理的换绑申诉。');
    appealState(false);
    setPill('appeals', pendLogin.length);
    setPill('rebind', pendRebind.length);
    var btns = document.querySelectorAll('button[data-appeal-act]');
    for (var i = 0; i < btns.length; i++) btns[i].onclick = onAppealAction;
    var obtns = document.querySelectorAll('button[data-appeal-override]');
    for (var j = 0; j < obtns.length; j++) obtns[j].onclick = onAppealOverride;
  }).catch(function(e){
    if (request === appealReadId) appealsFail(e.message === 'timeout' ? '申诉读取超时，请重试。' : '申诉列表暂时无法确认，请重新加载。');
  }).finally(function(){ clearTimeout(timer); });
}
function onAppealAction(){
  var act = this.getAttribute('data-appeal-act'), u = this.getAttribute('data-u');
  var aid = this.getAttribute('data-id'), rc = this.getAttribute('data-rc');
  var unified = !!(aid && rc);
  var isRebind = rc === 'REBIND';
  if (act === 'approve') {
    showModal('通过申诉', isRebind ? '确定通过「' + u + '」的换绑申诉吗？通过后将立即执行换绑：同类旧设备解绑、新设备绑入，绑定名额不变。' : (unified ? '确定通过「' + u + '」的申诉吗？通过后封禁立即解除；若是永久封禁，原密钥将恢复并留下「曾被封禁」记录。' + RESTART_NOTE_MAY : '确定通过「' + u + '」的申诉吗？通过后对方可以自己设置新密码。' + RESTART_NOTE_MAY), { okText: '确认通过', onOk: function(){
      api('/admin/api/appeals/approve', unified ? { username: u, appealId: aid } : { username: u }).then(function(r){ toast(r.msg || (r.ok ? '已通过。' : '操作未成功。')); loadAppeals(); loadLicense(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
    }});
  } else {
    showModal('驳回申诉', '请写清驳回原因，「' + u + '」能在申诉进度页看到。', { input: true, inputPlaceholder: '驳回原因', okText: '确认驳回', validate: function(v){ if (!String(v || '').trim()) return '驳回须填写原因。'; }, onOk: function(v){
      var reason = String(v || '').trim();
      if (!reason) { toast('驳回须填写原因。'); return; }
      api('/admin/api/appeals/reject', unified ? { username: u, appealId: aid, reason: reason } : { username: u, reason: reason }).then(function(r){ toast(r.msg || (r.ok ? '已驳回。' : '操作未成功。')); loadAppeals(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
    }});
  }
}

function onAppealOverride(){
  var act = this.getAttribute('data-appeal-override'), u = this.getAttribute('data-u'), aid = this.getAttribute('data-id');
  if (act === 'approve') {
    showModal('改判通过申诉', '确定将「' + u + '」这笔已驳回的申诉改判为通过吗？改判后按通过口径重新执行：封禁解除、原密钥按规恢复，全程留痕。', { okText: '确认改判', onOk: function(){
      api('/admin/api/appeals/approve', { username: u, appealId: aid, decision: 'approve', override: true }).then(function(r){ toast(r.msg || (r.ok ? '已改判。' : '改判未成功。')); loadAppeals(); loadLicense(); loadUsers(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
    }});
  } else {
    showModal('改判驳回申诉', '请写清改判原因。改判后按驳回口径执行（恢复封禁或回滚换绑），全程留痕。', { input: true, inputPlaceholder: '改判原因（必填）', okText: '确认改判', validate: function(v){ if (!String(v || '').trim()) return '改判驳回须填写原因。'; }, onOk: function(v){
      var reason = String(v || '').trim();
      if (!reason) { toast('改判驳回须填写原因。'); return; }
      api('/admin/api/appeals/reject', { username: u, appealId: aid, decision: 'reject', reason: reason, override: true }).then(function(r){ toast(r.msg || (r.ok ? '已改判。' : '改判未成功。')); loadAppeals(); loadLicense(); loadUsers(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
    }});
  }
}

// The legacy 20-row sample is never a complete queue, even when it has
// zero pending rows. Check this projection independently from keys and bans.
function verifiedDeviceQueue(r){
  var q = r.deviceReviewQueue, info = r.deviceReviewSummary;
  if (!info || !Array.isArray(q) || !Number.isSafeInteger(info.pending) || info.pending < 0 ||
      !Number.isSafeInteger(info.closed) || info.closed < 0 || info.shownClosed !== Math.min(20, info.closed) ||
      q.length !== info.pending + info.shownClosed) return false;
  var seen = new Set();
  function text(v){ return typeof v === 'string' && v.trim().length > 0; }
  return q.every(function(row,i){
    if (!row || !text(row.id) || seen.has(row.id) || !text(row.deviceHashShort) || row.deviceHashShort.length > 12 ||
        typeof row.escalated !== 'boolean' || !Array.isArray(row.accounts) || row.accounts.length < 2 ||
        !row.accounts.every(text) || new Set(row.accounts).size !== row.accounts.length) return false;
    seen.add(row.id);
    return i < info.pending ? row.status === 'pending' && row.decision == null :
      row.status === 'closed' && (row.decision === 'violation' || row.decision === 'dismissed');
  });
}
var licenseGeneration = 0;
function clearLicenseView(){
  setPill('devices', 0);
  ['lic-keys','lic-bans','lic-devices'].forEach(function(id){ $(id).textContent = '正在加载…'; });
  $('lic-devices').setAttribute('aria-busy','true');
  $('deviceReviewRefresh').disabled = true;
}
$('deviceReviewRefresh').onclick = loadLicense;
window.addEventListener('pagehide', function(){ ++licenseGeneration; clearLicenseView(); });
window.addEventListener('pageshow', function(event){ if (event.persisted) loadLicense(); });
function licenseRead(){
  var ctl = typeof AbortController === 'function' ? new AbortController() : null, timer;
  var timeout = new Promise(function(_,reject){
    timer = setTimeout(function(){ reject(new Error('timeout')); if (ctl) ctl.abort(); }, API_TIMEOUT_MS);
  });
  var request = fetch('/admin/api/license/overview?deviceQueue=1', { cache:'no-store', signal:ctl ? ctl.signal : undefined }).then(function(response){
    if (response.status !== 200 || response.redirected) throw new Error('http');
    return response.json();
  });
  return Promise.race([request,timeout]).then(function(r){
    if (!r || r.ok !== true || !Array.isArray(r.bans) || !Array.isArray(r.deviceReviews)) throw new Error('unconfirmed');
    return r;
  }).finally(function(){ clearTimeout(timer); });
}

/* 许可失败须三区同写（2026-11-13 修）：原 !r.ok 把 #lic-bans / #lic-devices
   置空无文案、catch 只写 #lic-keys，封禁台账遇失败即空白卡片。 */
function licenseFail(msg){
  failBox('lic-keys', msg, loadLicense);
  $('lic-bans').innerHTML = '<p class="empty">' + esc(msg) + '</p>';
  $('lic-devices').innerHTML = '<p class="empty">' + esc(msg) + '</p>';
  setPill('devices', 0);
}
function loadLicense(){
  var current = ++licenseGeneration;
  clearLicenseView();
  return licenseRead().then(function(r){
    if (current !== licenseGeneration) return;
    if (!r.ok) { licenseFail(r.msg || '许可概览加载失败。'); return; }
    if (!Array.isArray(r.keys) || !Array.isArray(r.bans) || !Array.isArray(r.deviceReviews)) { licenseFail('许可概览返回的数据格式不正确，请重新加载。'); return; }
    var shownKeys = r.keys.slice(-20).reverse();
    var kh = '';
    if (!shownKeys.length) kh = '<p class="empty">暂无密钥记录。</p>';
    shownKeys.forEach(function(k){
      kh += '<div class="row"><div class="who"><div class="login">' + (k.unbound ? '生成密钥（未绑账号）' : esc(k.username)) + '</div><div class="meta">' + esc(k.planName) + ' · 来源：' + (k.source === 'paid' ? '付费' : ((k.source === 'points' || (k.source === 'free' && k.sourceNote === '积分兑换（免费）')) ? '积分兑换' : '免费发放')) + ' · ' + esc(k.masked) + '<br>状态：' + esc(adminLabel(TXT_LIFE, k.lifecycle)) + ' · 账号：' + esc(adminLabel(TXT_LINK, k.link)) + ' · 计时：' + esc(adminLabel(TXT_TIMING, k.timing)) + (k.everBanned ? ' · 曾被封禁' : '') + '</div></div></div>';
    });
    $('lic-keys').innerHTML = '<h2 class="foldhead" id="keys-fold-head" style="margin-top:18px"><button type="button" class="fold-toggle" aria-expanded="false" aria-controls="keys-fold-body"><span class="fold-title">已发放密钥（' + shownKeys.length + ' 条' + (r.keys.length > shownKeys.length ? '，共 ' + r.keys.length + ' 条' : '') + '）</span><span class="foldchev" aria-hidden="true">展开 ▾</span></button></h2><div class="foldbody" id="keys-fold-body" hidden>' + kh + '</div>';
    bindFold('keys-fold-head', 'keys-fold-body');
    var hb = '';
    if (r.bans && r.bans.length) {
      var bansActive = [], bansHistory = [];
      for (var bansIdx = r.bans.length - 1; bansIdx >= 0; bansIdx--) {
        var curBan = r.bans[bansIdx];
        if (curBan.status === 'active') { bansActive.push(curBan); } else { bansHistory.push(curBan); }
      }
      var banRowHtml = function(curBan) {
        var cntT = (r.banActiveByTarget && typeof r.banActiveByTarget[curBan.targetType + '|' + curBan.target] === 'number') ? r.banActiveByTarget[curBan.targetType + '|' + curBan.target] : r.bans.filter(function(x){ return x.status === 'active' && x.targetType === curBan.targetType && x.target === curBan.target; }).length;
        var row = '<div class="row"><div class="who"><div class="login">' + esc(curBan.target || '') + '</div><div class="meta">' + esc(curBan.code) + ' · ' + esc(adminLabel(TXT_BAN_TARGET, curBan.targetType)) + ' · ' + (curBan.permanent ? '永久' : '限期') + ' · ' + esc(adminLabel(TXT_BAN_STATUS, curBan.status)) + '</div></div>';
        if (curBan.status === 'active' && curBan.id) { row += '<button class="btn" data-ban-unban="' + esc(curBan.id) + '" data-t="' + esc(curBan.target || '') + '" data-tt="' + esc(curBan.targetType || '') + '" data-cnt="' + cntT + '">直接解封</button>'; }
        row += '</div>';
        return row;
      };
      if (bansActive.length) {
        hb += '<h2 style="margin-top:18px">生效中的封禁（' + bansActive.length + ' 条）</h2>';
        for (var activeIdx = 0; activeIdx < bansActive.length; activeIdx++) { hb += banRowHtml(bansActive[activeIdx]); }
      } else {
        hb += '<p class="empty">当前没有生效中的封禁。</p>';
      }
      if (bansHistory.length) {
        var bansHistoryHtml = '';
        for (var historyIdx = 0; historyIdx < bansHistory.length; historyIdx++) { bansHistoryHtml += banRowHtml(bansHistory[historyIdx]); }
        hb += '<h2 class="foldhead" id="bans-fold-head" style="margin-top:18px"><button type="button" class="fold-toggle" aria-expanded="false" aria-controls="bans-fold-body"><span class="fold-title">历史记录（' + bansHistory.length + ' 条）</span><span class="foldchev" aria-hidden="true">展开 ▾</span></button></h2><div class="foldbody" id="bans-fold-body" hidden>' + bansHistoryHtml + '</div>';
      }
    } else {
      hb += '<p class="empty">暂无封禁记录。</p>';
    }
    $('lic-bans').innerHTML = hb;
    bindFold('bans-fold-head', 'bans-fold-body');
    var hd = '';
    var pendDevices = 0;
    if (verifiedDeviceQueue(r)) {
      var info = r.deviceReviewSummary;
      hd = '<p class="hint" role="status">待审 ' + info.pending + ' 条（全部） · 已处理 ' + info.closed + ' 条（最近显示 ' + info.shownClosed + ' 条）</p>';
      if (!info.pending) hd += '<p class="empty">当前没有待审的设备异常。</p>';
      r.deviceReviewQueue.forEach(function(rv){
        if (rv.status === 'pending') pendDevices++;
        hd += '<div class="row"><div class="who"><div class="login">' + esc(rv.id) + '</div><div class="meta">涉事账号：' + esc((rv.accounts || []).join('、')) + ' · 设备（前 12 位）：' + esc(rv.deviceHashShort || String(rv.deviceHash || '').slice(0, 12)) + ' · 状态：' + esc(adminLabel(TXT_RV_STATUS, rv.status)) + (rv.escalated ? ' · 已标转站长' : '') + (rv.decision ? ' · 结论：' + esc(adminLabel(TXT_RV_DECISION, rv.decision)) : '') + '</div></div>';
        if (rv.status === 'pending') {
          hd += '<button class="btn danger" data-review-act="violation" data-r="' + esc(rv.id) + '">违规成立（永封）</button>'
            + '<button class="btn ghost" data-review-act="dismissed" data-r="' + esc(rv.id) + '">不成立（关闭）</button>'
            + '<button class="btn ghost" data-review-act="escalate" data-r="' + esc(rv.id) + '">拿不准·转站长</button>';
        } else if (rv.decision === 'violation') {
          hd += '<button class="btn" data-review-override="dismissed" data-r="' + esc(rv.id) + '">改判不成立（解封恢复）</button>';
        } else if (rv.decision === 'dismissed') {
          hd += '<button class="btn danger" data-review-override="violation" data-r="' + esc(rv.id) + '">改判违规成立</button>';
        }
        hd += '</div>';
      });
    } else {
      hd = '<p class="empty" role="status">设备待审总数未确认，请刷新台账与队列。近期摘要不能代替全部待审。</p>';
    }
    $('lic-devices').innerHTML = hd;
    setPill('devices', pendDevices);
    var rbtns = document.querySelectorAll('button[data-review-act]');
    for (var j = 0; j < rbtns.length; j++) rbtns[j].onclick = function(){
      var act = this.getAttribute('data-review-act'), rid = this.getAttribute('data-r');
      var labels = { violation: '裁决违规成立：将对涉事两个账号永久封禁并封禁该设备码。', dismissed: '裁决不成立：关闭记录，不留封禁。', escalate: '标记为拿不准、转站长裁决（记录保持待审）。' };
      showModal('设备异常裁决', labels[act] || '', { okText: '确认', onOk: function(){
        api('/admin/api/license/review-decide', { reviewId: rid, decision: act }).then(function(r){ toast(r.msg || (r.ok ? '已处理。' : '处理未成功。')); loadLicense(); loadUsers(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); })
      }});
    };
    var obtns2 = document.querySelectorAll('button[data-review-override]');
    for (var k2 = 0; k2 < obtns2.length; k2++) obtns2[k2].onclick = function(){
      var act2 = this.getAttribute('data-review-override'), rid2 = this.getAttribute('data-r');
      var labels2 = { violation: '改判违规成立：将对涉事账号永久封禁并封禁该设备码（原不成立结论留痕）。', dismissed: '改判不成立：将解除本记录产生的封禁并恢复被回收密钥（原违规结论留痕）。' };
      showModal('设备异常改判', labels2[act2] || '', { okText: '确认改判', onOk: function(){
        api('/admin/api/license/review-decide', { reviewId: rid2, decision: act2, override: true }).then(function(r){ toast(r.msg || (r.ok ? '已改判。' : '改判未成功。')); loadLicense(); loadUsers(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); })
      }});
    };
    var ubtns = document.querySelectorAll('button[data-ban-unban]');
    for (var k3 = 0; k3 < ubtns.length; k3++) ubtns[k3].onclick = function(){
      var bid = this.getAttribute('data-ban-unban'), tgt = this.getAttribute('data-t'), tt = this.getAttribute('data-tt') || 'account', cntB = parseInt(this.getAttribute('data-cnt') || '1', 10);
      showModal('直接解封', tt === 'account'
        ? '确定直接解除对「' + tgt + '」的封禁吗？该账号共有 ' + cntB + ' 条生效中的封禁，确认后将一并全部解除，关联回收密钥将按规恢复，全程留痕。'
        : '确定直接解除对「' + tgt + '」的这条封禁吗？该对象共有 ' + cntB + ' 条生效中的封禁，本次仅解除所点这一条，其余请逐条解除，全程留痕。', { okText: '确认解封', onOk: function(){
        api('/admin/api/license/unban', { banId: bid }).then(function(r){ toast(r.msg || (r.ok ? '已解封。' : '解封未成功。')); loadLicense(); loadUsers(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); })
      }});
    };
  }).catch(function(){
    if (current === licenseGeneration) licenseFail('无法确认许可台账与设备待审队列，请重新加载。');
  }).finally(function(){
    if (current === licenseGeneration) {
      $('lic-devices').setAttribute('aria-busy','false');
      $('deviceReviewRefresh').disabled = false;
    }
  });
}
$('create-show').onclick = function(){ $('create-pass').type = this.checked ? 'text' : 'password'; };
$('create-btn').onclick = function(){
  var un = String($('create-user').value || '').trim();
  var pw = String($('create-pass').value || '');
  var dn = String($('create-name').value || '').trim();
  if (!un) { toast('请先填写账号。'); return; }
  if (!pw) { toast('请先填写初始密码。'); return; }
  var btn = $('create-btn'); btn.disabled = true;
  api('/admin/api/users/create', { username: un, password: pw, displayName: dn }).then(function(r){
    btn.disabled = false;
    if (!r || r.ok !== true || !r.username) {
      if (r && r.ok === false && r.code && r.msg) showModal('创建未成功', r.msg, { okText: '知道了', cancelText: '关闭' });
      else showModal('创建结果待核对', (r && r.ok === false && r.msg || '未收到明确回执。') + '请先核对账号列表，不要重复提交。', { okText: '知道了', cancelText: '关闭' });
      return;
    }
    $('create-user').value = ''; $('create-pass').value = ''; $('create-name').value = '';
    $('create-pass').type = 'password'; $('create-show').checked = false;
    if (r.trialOk !== true) {
      var trialMsg = r.trialOk === false ? '试用发放未成功' : '尚未确认试用发放';
      showModal('账号已创建', '账号「' + r.username + '」已创建，' + trialMsg + '。请先核对试用权益，不要重复创建账号。', { okText: '知道了', cancelText: '关闭' });
    } else {
      var exp = r.trialExpiresMs ? fmtTime(r.trialExpiresMs) : '';
      showModal('已创建', '账号「' + r.username + '」已创建，3 天试用已发放（仅限 Windows 和 Android 客户端）' + (exp ? '（试用到期：' + exp + '）' : '') + '。请把账号和初始密码交付对方，对方登录后可自行修改密码。设备与权限请按分发规矩另行分配。', { okText: '知道了', cancelText: '关闭' });
    }
    loadUsers();
  }).catch(function(){ btn.disabled = false; showModal('创建结果待核对', '网络连接异常，请先核对账号列表，不要重复提交。', { okText: '知道了', cancelText: '关闭' }); });
};
$('lic-issue-btn').onclick = function(){
  var u = String($('lic-user').value || '').trim();
  var plan = $('lic-plan').value;
  var src = document.querySelector('input[name="lic-source"]:checked');
  if (!u) { toast('请先填写账号。'); return; }
  if (!src) { toast('必须选择密钥来源（付费购买入账 / 免费发放）。'); return; }
  var licSel = $('lic-plan');
  var licPlanLabel = plan;
  if (licSel && licSel.selectedIndex > -1 && licSel.options[licSel.selectedIndex]) licPlanLabel = licSel.options[licSel.selectedIndex].textContent;
  var actNow = $('lic-activate-now') ? $('lic-activate-now').checked : true;
  showModal('发放密钥', '确定给「' + u + '」发放 ' + licPlanLabel + ' 密钥吗？来源：' + (src.value === 'paid' ? '付费购买入账（网页版远控须有有效授权）' : '免费发放（不自动开通网页版远控）') + '。' + (actNow ? '发放并立即激活，发放即开始计时。' : '不立即激活，用户兑换后起算。'), { okText: '确认发放', onOk: function(){
    api('/admin/api/license/issue', { username: u, plan: plan, source: src.value, activateNow: actNow }).then(function(r){ toast(r.msg || (r.ok ? '已发放。' : '发放未成功。')); if (r.ok) loadLicense(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); })
  }});
};

function copyText(s){
  function done(){ toast('已复制。'); }
  function failed(){ toast('复制失败，请手动复制。'); }
  if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(s).then(done).catch(function(){ if (fallbackCopy(s)) done(); else failed(); }); }
  else if (fallbackCopy(s)) done(); else failed();
}
function fallbackCopy(s){
  var ta = document.createElement('textarea');
  ta.value = s; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  var okCopy = false;
  try { okCopy = !!document.execCommand('copy'); } catch (e) { okCopy = false; }
  document.body.removeChild(ta);
  return okCopy;
}
$('gen-btn').onclick = function(){
  var plan = $('gen-plan').value;
  var planLabel = $('gen-plan').options[$('gen-plan').selectedIndex].textContent;
  var src = document.querySelector('input[name="gen-source"]:checked');
  if (!src) { toast('必须选择密钥来源（付费购买入账 / 免费发放）。'); return; }
  showModal('生成密钥', '确定生成一把「' + planLabel + '」密钥串吗？不绑任何账号，首个兑换的账号即归属。来源：' + (src.value === 'paid' ? '付费购买入账（网页版远控须有有效授权）' : '免费发放（不自动开通网页版远控）') + '。', { okText: '确认生成', onOk: function(){
    api('/admin/api/license/generate', { plan: plan, source: src.value }).then(function(r){
      if (!r.ok) { toast(r.msg || '生成未成功。'); return; }
      $('gen-result').style.display = 'block';
      $('gen-str').textContent = r.keyStr;
      toast(r.msg || '已生成。');
      loadGenerated();
      loadLicense();
    }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
  }});
};
$('gen-copy').onclick = function(){ var s = $('gen-str').textContent; if (s) copyText(s); };
/* 长列表默认折叠（站长 2026-10-26 15:38 令）：已发放密钥概览与生成记录只显标题行（含条数），
   点标题展开/收起；每次进入密钥发放视图都回到折叠态，不记忆上次展开。 */
function foldSet(head, body, open){
  if (!head || !body) return;
  var button = head.querySelector('.fold-toggle');
  if (!open && body.contains(document.activeElement) && button.getClientRects().length) button.focus();
  button.setAttribute('aria-expanded', String(open));
  button.querySelector('.foldchev').textContent = open ? '收起 ▴' : '展开 ▾';
  body.hidden = !open;
  body.classList.toggle('open', open);
}
function bindFold(headId, bodyId){
  var head = $(headId), body = $(bodyId);
  if (!head || !body) return;
  var button = head.querySelector('.fold-toggle');
  // Enter 和空格交给原生按钮，只处理关闭，避免同一按键切换两次。
  button.onclick = function(){ foldSet(head, body, body.hidden); };
  button.onkeydown = body.onkeydown = function(e){
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || body.hidden) return;
    e.preventDefault();
    foldSet(head, body, false);
  };
  button.onfocus = function(){
    var top = document.querySelector('.stickyhead').getBoundingClientRect().bottom + 6;
    var y = button.getBoundingClientRect().top;
    if (y < top) window.scrollBy(0, y - top);
  };
}
function resetFolds(){
  foldSet($('keys-fold-head'), $('keys-fold-body'), false);
  foldSet($('gen-fold-head'), $('gen-list'), false);
  foldSet($('bans-fold-head'), $('bans-fold-body'), false);
}
bindFold('gen-fold-head', 'gen-list');
window.addEventListener('pagehide', resetFolds);
function loadGenerated(){
  // 重新加载时原重试按钮会被替换，先把焦点交还给该组入口。
  if ($('gen-list').contains(document.activeElement)) $('gen-fold-head').querySelector('.fold-toggle').focus();
  api('/admin/api/license/generated').then(function(r){
    if (!r.ok) { failBox('gen-list', r.msg || '生成记录加载失败。', loadGenerated); return; }
    if (!Array.isArray(r.records)) { failBox('gen-list', '生成记录返回的数据格式不正确，请重新加载。', loadGenerated); return; }
    $('gen-count').textContent = '（' + r.records.length + ' 条）';
    if (!r.records.length) { $('gen-list').innerHTML = '<p class="empty">还没有生成记录。</p>'; return; }
    var label = { unclaimed: '未认领', claimed: '已认领', voided: '已作废', 'claimed-revoked': '已认领（已回收）', revoked: '已回收' };
    $('gen-list').innerHTML = r.records.map(function(rec){
      var h = '<div class="row"><div class="who"><div class="login">' + esc(rec.planName) + '</div>'
        + '<div class="meta">生成时间：' + esc(fmtTime(rec.createdAt)) + ' · 来源：' + (rec.source === 'paid' ? '付费购买入账' : '免费发放')
        + ' · 状态：' + esc(label[rec.status] || rec.status) + ((rec.status === 'claimed' || rec.status === 'claimed-revoked') && rec.claimedBy ? '（认领账号：' + esc(rec.claimedBy) + (rec.claimedAt ? ' · ' + esc(fmtTime(rec.claimedAt)) : '') + '）' : '')
        + '<br>' + (rec.str ? esc(rec.str) : esc(rec.masked)) + '</div></div>';
      if (rec.str) h += '<button class="btn ghost" data-gen-copy="' + esc(rec.str) + '">复制</button>';
      if (rec.status === 'unclaimed') h += '<button class="btn ghost" data-gen-void="' + esc(rec.id) + '" data-gen-label="' + esc(rec.planName) + '">作废</button>';
      return h + '</div>';
    }).join('');
    var btns = document.querySelectorAll('button[data-gen-copy]');
    for (var i = 0; i < btns.length; i++) btns[i].onclick = function(){ copyText(this.getAttribute('data-gen-copy')); };
    var vbtns = document.querySelectorAll('button[data-gen-void]');
    for (var j = 0; j < vbtns.length; j++) vbtns[j].onclick = function(){
      var kid = this.getAttribute('data-gen-void'); var label = this.getAttribute('data-gen-label');
      showModal('作废生成密钥', '确定作废这把未认领的「' + label + '」生成密钥吗？作废后该串立即失效、永不再用，无法恢复。', { okText: '确认作废', onOk: function(){
        api('/admin/api/license/void-generated', { keyId: kid }).then(function(r){
          if (!r.ok) { toast(r.msg || '作废未成功。'); return; }
          toast(r.msg || '已作废。');
          loadGenerated();
          loadLicense();
        }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
      }});
    };
  }).catch(function(){ failBox('gen-list', '生成记录加载失败，请重新加载。', loadGenerated); });
}

function supportTicketRow(t){
  var who = t.anon ? ('未登录访客' + (t.verifiedAccount ? '（已核对账号：' + esc(t.verifiedAccount) + '）' : '')) : esc(t.user || '');
  var h = '<div class="row"><div class="who"><div class="login">' + who + '</div>'
    + '<div class="meta">' + (t.email ? '联系邮箱：' + esc(t.email) + '<br>' : '') + '工单号：' + esc(t.id) + ' · 状态：' + (t.status === 'open' ? '处理中' : '已关闭') + '</div>'
    + (t.description ? '<div class="appeal-desc">' + esc(t.description) + '</div>' : '');
  (t.messages || []).forEach(function(m){
    h += '<div class="appeal-desc">' + esc(m.role === 'agent' ? '人工客服' : '用户') + '：' + esc(m.text) + '</div>';
  });
  h += '</div>';
  if (t.status === 'open') {
    h += '<button class="btn" data-support-act="reply" data-t="' + esc(t.id) + '">回复</button>'
      + '<button class="btn danger" data-support-act="close" data-t="' + esc(t.id) + '">关闭工单</button>';
  }
  return h + '</div>';
}
var supportInboxRead = 0;
function loadSupportInbox(){
  var read = ++supportInboxRead;
  setPill('support', 0);
  $('supportInbox').innerHTML = '<p class="empty" role="status">正在读取工单…</p>';
  return api('/support/api/admin/tickets').then(function(r){
    if (read !== supportInboxRead) return;
    if (r.ok !== true) { failBox('supportInbox', r.msg || '收件箱暂时无法打开。请确认已在同一浏览器中登录站长账号后刷新。', loadSupportInbox); setPill('support', 0); return; }
    var seen = new Set();
    if (!Array.isArray(r.tickets) || !r.tickets.every(function(t){
      if (!t || typeof t.id !== 'string' || !t.id.trim() || seen.has(t.id) ||
          (t.status !== 'open' && t.status !== 'closed') || !Array.isArray(t.messages)) return false;
      seen.add(t.id);
      return t.messages.every(function(m){ return m && (m.role === 'agent' || m.role === 'user') && typeof m.text === 'string'; });
    })) { failBox('supportInbox', '收件箱返回的数据格式不正确，请重新加载。', loadSupportInbox); setPill('support', 0); return; }
    var open = r.tickets.filter(function(t){ return t.status === 'open'; });
    setPill('support', open.length);
    var closed = r.tickets.filter(function(t){ return t.status !== 'open'; }).slice(0, 10);
    var h = open.length ? open.map(supportTicketRow).join('') : '<p class="empty">现在没有待处理的客服工单。</p>';
    if (closed.length) h += '<h2 style="margin-top:18px">近期已关闭</h2>' + closed.map(supportTicketRow).join('');
    $('supportInbox').innerHTML = h;
    var btns = document.querySelectorAll('#supportInbox button[data-support-act]');
    for (var i = 0; i < btns.length; i++) btns[i].onclick = onSupportAction;
  }).catch(function(){ if (read !== supportInboxRead) return; failBox('supportInbox', '收件箱加载失败，请重新加载。', loadSupportInbox); setPill('support', 0); });
}
function onSupportAction(){
  var act = this.getAttribute('data-support-act'), tid = this.getAttribute('data-t');
  if (act === 'close') {
    showModal('关闭工单', '确定关闭这张工单吗？关闭后，该会话结束转人工状态，用户可重新发起咨询。', { okText: '确认关闭', onOk: function(){
      api('/support/api/admin/close', { ticketId: tid }).then(function(r){ toast(r.ok === true && r.ticketId === tid && r.action === 'close' ? '工单已关闭。' : (r.ok === false && r.msg || '未收到对应工单的有效回执，请先核对，勿重复提交。')); loadSupportInbox(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); })
    }});
    return;
  }
  showModal('回复工单', '回复内容将以「人工客服」的名义显示在用户的客服会话中。', { input: true, inputPlaceholder: '请输入回复内容', okText: '发送回复', validate: function(v){ if (!String(v || '').trim()) return '回复内容不能为空。'; }, onOk: function(v){
    var text = String(v || '').trim();
    if (!text) { toast('回复内容不能为空。'); return; }
    api('/support/api/admin/reply', { ticketId: tid, text: text }).then(function(r){ toast(r.ok === true && r.ticketId === tid && r.action === 'reply' ? '回复已发送。' : (r.ok === false && r.msg || '未收到对应工单的有效回执，请先核对，勿重复提交。')); loadSupportInbox(); }).catch(function(){ toast('网络连接异常，请稍后再试。'); })
  }});
}

$('btnExtLogout').onclick = function(){
  if (!confirm('确定退出站长管理吗？退出后须从软件中重新打开才能再次进入。')) return;
  api('/admin/api/logout', {}).then(function(){ location.href = '/admin/logout'; }).catch(function(){ location.href = '/admin/logout'; });
};

var adminOrderRead = 0;
function confirmedAdminOrders(rows){
  if (!Array.isArray(rows)) return false;
  var ids = new Set();
  return rows.every(function(o){
    if (!o || typeof o.id !== 'string' || !o.id.trim() || o.id !== o.id.trim() || ids.has(o.id) ||
        ['pending_pay','reviewing','completed','rejected','cancelled','expired'].indexOf(o.status) < 0) return false;
    if (o.status === 'reviewing' &&
        ((o.stage !== 1 && o.stage !== 2) || !Number.isFinite(o.amount) || o.amount <= 0)) return false;
    ids.add(o.id);
    return true;
  });
}
function loadPayOrders(cursor){
  var read = ++adminOrderRead, box = $('payOrders');
  var keepFocus = box.contains(document.activeElement);
  setPill('orders', 0);
  box.innerHTML = '<p class="empty" role="status" tabindex="-1">正在读取付款订单…</p>';
  var loading = box.firstElementChild;
  if (keepFocus) loading.focus({preventScroll:true});
  function failed(message){
    var refocus = document.activeElement === loading;
    failBox('payOrders', message, loadPayOrders);
    if (refocus) box.querySelector('button')?.focus({preventScroll:true});
  }
  return api('/admin/api/orders' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')).then(function(r){
    if (read !== adminOrderRead) return;
    if (r?.ok !== true) { failed(r?.msg || '订单加载失败。'); return; }
    if (typeof r.enabled !== 'boolean' || !confirmedAdminOrders(r.orders) || (r.recent != null && !confirmedAdminOrders(r.recent))) { failed('订单列表尚未确认，请重新加载。'); return; }
    var list = (r.orders || []).filter(function(o){ return o.status === 'reviewing' || o.status === 'pending_pay'; });
    var done = (r.recent || r.orders || []).filter(function(o){ return o.status !== 'reviewing' && o.status !== 'pending_pay'; }).slice(0, 8);
    setPill('orders', r.reviewing == null ? list.filter(function(o){ return o.status === 'reviewing'; }).length : r.reviewing);
    var h = '<p class="hint" id="payOrdersReadState" tabindex="-1">截图付款通道：' + (r.enabled ? '已开放' : '未开放（点火时开启）') + '。审核中 ' + list.filter(function(o){return o.status==='reviewing';}).length + ' 单。</p>';
    // V2 §5.3：官方账单 CSV 导入（辅路径）＋截图保留清理（180 天）手动触发
    h += '<div class="row"><div class="who"><div class="meta">官方账单导入：从微信收款小账本 / 支付宝商家服务导出 CSV 后上传；服务端按渠道＋收款主体＋平台交易单号去重入库，导入后未确认订单自动重跑匹配。文件不长期存明文流水。</div></div>'
      + '<label class="btn ghost">选择账单 CSV<input type="file" id="billCsvFile" accept=".csv,text/csv" style="display:none"></label>'
      + '<button class="btn" id="btnImportBill">导入账单</button>'
      + '<button class="btn ghost" id="btnRetentionSweep">清理过期截图</button></div>'
      + '<p class="meta" id="billResult"></p>';
    if (!list.length) h += '<p class="empty">暂无待处理订单。</p>';
    list.forEach(function(o){
      /* 金额/渠道缺字段时不许原样印出 undefined（2026-11-13 修）：缺金额显 —，
         非微信/支付宝的渠道原样显示、不再默认写成「支付宝」。 */
      var amt = Number.isFinite(o.amount) && o.amount > 0 ? String(o.amount) : '—';
      var meth = o.method === 'wechat' ? '微信' : (o.method === 'alipay' ? '支付宝' : (o.method ? esc(o.method) : '—'));
      h += '<div class="row"><div class="who"><div class="meta">' + esc(o.username || '') + ' · ' + esc(o.planName || '') + ' · ' + amt + ' 元 · ' + meth + ' · ' + esc(o.statusText || '') + (o.status === 'reviewing' ? '（第 ' + o.stage + ' 审）' : '') + '</div>'
        + '<div class="meta">单号 ' + esc(o.id) + (o.orderNo ? ' · 付款订单号 ' + esc(o.orderNo) : '') + ' · ' + (Number.isSafeInteger(o.createdAt) && o.createdAt > 0 && o.createdAt <= 8640000000000000 ? fmtTime(o.createdAt) : '时间待确认') + '</div></div>';
      if (o.status === 'reviewing') {
        var guard = ' data-stage="' + o.stage + '" data-revision="' + esc(o.revision || '') + '"';
        if (!(o.stage === 1 && o.review1)) {
        h += '<a class="btn ghost" href="/admin/api/orders/' + encodeURIComponent(o.id) + '/screenshot" target="_blank" rel="noopener">看截图</a>'
          + '<button class="btn" data-po-act="approve"' + guard + ' data-id="' + esc(o.id) + '">' + (o.stage === 2 ? '二审通过（结案）' : '一审通过（预审）') + '</button>'
          + '<button class="btn danger" data-po-act="reject"' + guard + ' data-id="' + esc(o.id) + '">驳回</button>';
        if (o.stage === 2) h += '<button class="btn danger" data-po-act="fake"' + guard + ' data-id="' + esc(o.id) + '">判假封禁</button>';
        }
        // V2 §5.2 到账核对区（未发钥的审核单）：站长在官方 App 看到到账后点
        // 「确认到账」，服务端写可信台账、worker 随即匹配并发钥；到账时间默认
        // 买家提交截图的时间，可改。预审未过时先确认到账亦可，仍须等预审通过才发钥。
        if (!o.keyId) {
          h += '<div class="meta" style="margin-top:8px">到账核对：' + esc(o.statusText || '') + ' · 金额 ' + o.amount + ' 元 · 交易单号 ' + esc(o.orderNo || '—') + ' · 提交 ' + fmtTime(o.submittedAt || o.createdAt) + '</div>'
            + '<label class="meta" style="margin-top:4px">到账时间 <input type="datetime-local" step="1" id="paidat-' + esc(o.id) + '" value="' + fmtLocalInput(o.submittedAt || o.createdAt) + '"></label>'
            + ' <button class="btn" data-po-confirm="1" data-id="' + esc(o.id) + '" data-channel="' + esc(o.method || '') + '" data-amount="' + (o.amountCents || '') + '" data-txid="' + esc(o.orderNo || '') + '">确认到账</button>';
        }
      }
      h += '</div>';
    });
    if (done.length) {
      h += '<h2 style="margin-top:14px">近期已结束</h2>';
      done.forEach(function(o){ h += '<div class="row"><div class="who"><div class="meta">' + esc(o.username || '') + ' · ' + esc(o.planName || '') + ' · ' + (Number.isFinite(o.amount) && o.amount > 0 ? String(o.amount) : '—') + ' 元 · ' + esc(o.statusText || '') + (o.fakeFlag ? ' · 已判假' : '') + '</div></div></div>'; });
    }
    h += '<p>待办共 ' + (r.total || 0) + ' 单。</p>' + (r.nextCursor ? '<button class="btn" id="orders-next">下一页待办</button>' : '') + (cursor ? '<button class="btn ghost" id="orders-first">返回首屏</button>' : '');
    var refocus = document.activeElement === loading;
    box.innerHTML = h;
    if (refocus) $('payOrdersReadState').focus({preventScroll:true});
    if ($('orders-next')) $('orders-next').onclick = function(){ loadPayOrders(r.nextCursor); };
    if ($('orders-first')) $('orders-first').onclick = function(){ loadPayOrders(); };
    box.querySelectorAll('[data-po-act]').forEach(function(el){
      el.onclick = function(){
        if (el.disabled) return;
        var act = el.getAttribute('data-po-act'), id = el.getAttribute('data-id');
        var st = parseInt(el.getAttribute('data-stage') || '0', 10);
        var label = act === 'approve' ? '确认裁定通过？' : (act === 'fake' ? '确认判假？将封禁该账号并回收其密钥。' : '确认驳回该订单？');
        if (!confirm(label)) return;
        el.disabled = true;
        api('/admin/api/orders/decide', { orderId: id, decision: act, expectStage: st, expectRevision: el.getAttribute('data-revision') }).then(function(rr){ toast(rr.ok ? '已处理。' : (rr.msg || '处理未成功。')); loadPayOrders(cursor); loadLicense(); }).catch(function(){ el.disabled = false; toast('网络连接异常，请稍后再试。'); })
      };
    });
    // V2 §5.2：确认到账（主路径）。金额/单号/渠道取订单自身值，到账时间默认
    // 提交时间、可改；服务端逐项核对，对不上回 409、不写台账。
    box.querySelectorAll('[data-po-confirm]').forEach(function(el){
      el.onclick = function(){
        var id = el.getAttribute('data-id');
        var channel = el.getAttribute('data-channel');
        var amountCents = parseInt(el.getAttribute('data-amount'), 10);
        var txid = el.getAttribute('data-txid');
        var input = document.getElementById('paidat-' + id);
        var paidAt = input && input.value ? new Date(input.value).getTime() : null;
        if (!channel || !amountCents || !txid || !paidAt) { toast('到账信息不完整，无法确认。'); return; }
        if (!confirm('确认该笔 ' + (channel === 'wechat' ? '微信' : '支付宝') + ' 收款 ' + (amountCents / 100) + ' 元已到账？确认后将写入可信台账并自动发钥（交易单号 ' + txid + '）。')) return;
        api('/admin/api/orders/confirm-receipt', { orderId: id, channel: channel, amountCents: amountCents, providerTxId: txid, paidAt: paidAt }).then(function(rr){
          toast(rr.ok ? (rr.keyId ? '已确认到账，密钥已发放。' : '已确认到账，正在发钥。') : (rr.msg || '确认未成功。'));
          loadPayOrders(); loadLicense();
        }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
      };
    });
    // V2 §5.3：官方账单 CSV 导入（辅路径）——读 dataURL 去前缀后发 base64，
    // 服务端按 UTF-8/GBK 解码、去重入库、导入后自动重跑未确认队列。
    var billBtn = $('btnImportBill');
    if (billBtn) billBtn.onclick = function(){
      var f = $('billCsvFile'); var file = f && f.files && f.files[0];
      if (!file) { toast('请先选择官方账单 CSV 文件。'); return; }
      var rd = new FileReader();
      rd.onload = function(){
        var b64 = String(rd.result || '').replace(/^data:[^,]*,/, '');
        api('/admin/api/orders/import-bill', { csvBase64: b64, fileName: file.name }).then(function(rr){
          var msg = rr.ok ? ('已导入 ' + (rr.imported || 0) + ' 条，跳过 ' + (rr.skipped || 0) + ' 条。') : (rr.msg || '导入未成功。');
          if (rr.errors && rr.errors.length) msg += ' 首条错误：' + rr.errors[0];
          toast(msg); var br = $('billResult'); if (br) br.textContent = msg; loadPayOrders();
        }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
      };
      rd.onerror = function(){ toast('读取文件失败，请重试。'); };
      rd.readAsDataURL(file);
    };
    // V2 §7：截图保留清理（180 天）手动触发；另有每日定时自动跑。
    var swBtn = $('btnRetentionSweep');
    if (swBtn) swBtn.onclick = function(){
      if (!confirm('清理 180 天前已终态订单的付款截图？台账与订单号登记不动。')) return;
      api('/admin/api/orders/retention-sweep', {}).then(function(rr){ toast(rr.ok ? ('已清理 ' + (rr.deleted || 0) + ' 张过期截图（扫描 ' + (rr.scanned || 0) + ' 单）。') : (rr.msg || '清理未成功。')); }).catch(function(){ toast('网络连接异常，请稍后再试。'); });
    };
  }).catch(function(){ if (read === adminOrderRead) failed('订单加载失败，请重新加载。'); });
}
// A history row is evidence of a completed review, not merely a row in a response.
function assistantHistory(rows, names){
  var seen = new Set();
  if (!Array.isArray(rows) || !rows.every(function(e){
    if (!e || !Number.isSafeInteger(e.id) || e.id <= 0 || seen.has(e.id) ||
        e.status !== 'done' || typeof e.type !== 'string' || !e.type.trim() ||
        typeof e.refId !== 'string' || !e.refId.trim() || !Number.isSafeInteger(e.handledAt) ||
        e.handledAt <= 0 || e.handledAt > 8640000000000000 ||
        (e.handledBy != null && typeof e.handledBy !== 'string') ||
        (e.result != null && typeof e.result !== 'string')) return false;
    seen.add(e.id);
    return true;
  })) return '<p class="empty" role="status">最近已处理记录尚未确认。 <button type="button" class="btn" id="assistantHistoryRetry">重新加载</button></p>';
  if (!rows.length) return '<p class="empty" role="status">暂无已处理记录。</p>';
  return rows.map(function(e){
    var type = Object.prototype.hasOwnProperty.call(names, e.type) ? names[e.type] : '其他事项';
    return '<div class="row"><div class="who"><div class="meta">' + esc(type) + ' · ' + esc(e.refId) +
      ' · ' + esc(e.handledBy || '处理人未记录') + ' · ' + esc(adminLabel(TXT_RESULT, e.result || '')) +
      ' · ' + fmtTime(e.handledAt) + '</div></div></div>';
  }).join('');
}
var assistantApiRead = 0;
function loadAssistantApi(){
  var read = ++assistantApiRead, box = $('assistantApi');
  var keepFocus = box.contains(document.activeElement);
  box.innerHTML = '<p class="empty" role="status" tabindex="-1">正在读取助手队列…</p>';
  var loading = box.firstElementChild;
  if (keepFocus) loading.focus({preventScroll:true});
  function fail(message){
    var refocus = document.activeElement === loading;
    failBox('assistantApi', message, loadAssistantApi);
    if (refocus) box.querySelector('button')?.focus({preventScroll:true});
  }
  return api('/admin/api/assistant').then(function(r){
    if (read !== assistantApiRead) return;
    if (r?.ok !== true) { fail(r?.msg || '加载失败。'); return; }
    var names = { order: '付款订单', appeal: '申诉', rebind: '换绑申请', device_review: '设备异常', forum: '论坛待审', support: '客服工单', profile_mod: '资料申诉', growth: '邀请活动', owner_notice: '站长通知' };
    if (!r.counts || !Object.keys(names).every(function(k){ return isCount(r.counts[k]); })
        || !r.token || ['active','revoked','none'].indexOf(r.token.status) < 0 || !Array.isArray(r.recentDone)) {
      fail('助手队列或令牌状态未确认。'); return;
    }
    var h = '<div class="row"><div class="who"><div class="meta">待处理计数</div><div>' + Object.keys(names).map(function(k){ return names[k] + ' ' + r.counts[k]; }).join(' · ') + '</div></div></div>';
    var t = r.token || {};
    h += '<div class="row"><div class="who"><div class="meta">助手令牌</div><div>状态：' + esc(t.status === 'active' ? '已启用' : (t.status === 'revoked' ? '已吊销' : '未生成'))
      + (t.createdAt ? ' · 生成于 ' + fmtTime(t.createdAt) : '')
      + (t.lastUsedAt ? ' · 最近调用 ' + fmtTime(t.lastUsedAt) : (t.lastUsedAt === null ? ' · 尚无调用' : ''))
      + '<br>明文文件：' + esc(t.plainFile || '') + '（600 权限，助手经 SSH 自取）</div></div>'
      + '<button class="btn" id="tokGen" type="button">' + (t.status === 'active' ? '重置令牌' : '生成令牌') + '</button>'
      + (t.status === 'active' ? '<button class="btn danger" id="tokRev" type="button">吊销</button>' : '') + '</div>';
    h += '<h2 id="assistantHistoryHeading" tabindex="-1" style="margin-top:14px">最近已处理</h2>' + assistantHistory(r.recentDone, names);
    var refocus = document.activeElement === loading;
    box.innerHTML = h;
    var retry = $('assistantHistoryRetry');
    if (retry) retry.onclick = loadAssistantApi;
    if (refocus) (retry || $('assistantHistoryHeading')).focus({preventScroll:true});
    var g = $('tokGen'); if (g) g.onclick = function(){ if (g.disabled) return; if (!confirm('生成/重置令牌后，旧令牌立即失效，助手需重新经 SSH 领取新令牌。继续？')) return; g.disabled = true; api('/admin/api/assistant/token', { action: 'generate' }).then(function(rr){ toast(rr.ok ? '令牌已生成，明文已写入服务器文件。' : '生成失败。'); loadAssistantApi(); }).catch(function(){ g.disabled = false; toast('网络连接异常，请稍后再试。'); }) };
    var v = $('tokRev'); if (v) v.onclick = function(){ if (v.disabled) return; if (!confirm('吊销后助手接口立即不可用。继续？')) return; v.disabled = true; api('/admin/api/assistant/token', { action: 'revoke' }).then(function(rr){ toast(rr.ok ? '已吊销。' : '吊销失败。'); loadAssistantApi(); }).catch(function(){ v.disabled = false; toast('网络连接异常，请稍后再试。'); }) };
  }).catch(function(){ if (read === assistantApiRead) fail('加载失败，请重新加载。'); });
}

/* 邀请活动只读总览（PDF 专项07）：后台此前有 /admin/api/growth/* 接口
   却无页面入口，站长在后台看不到活动/官方码/待审概况。本视图只读
   GET overview，不新增任何写操作、不扩大角色（仍在 isAdmin 门内）。 */
// 资格登记不等于终审待办。仅按当前领取和终审状态计数，不另判可领期限或权益。
function growthReviews(rows){
  var seen = new Set(), counts = {pending:0, approved:0, revoked:0, other:0};
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || typeof row.username !== 'string' || !row.username.trim() || seen.has(row.username.trim())) return null;
    seen.add(row.username.trim());
    var review = row.finalReview, claimed = Number.isSafeInteger(row.claimedAt) && row.claimedAt > 0 && row.claimedAt <= 8640000000000000;
    if (row.status === 'claimed' && claimed && (review === 'pending' || review === 'approved')) counts[review]++;
    else if (row.status === 'revoked' && claimed && review === 'revoked') counts.revoked++;
    else if (['eligible','eligible-extended','expired'].indexOf(row.status) >= 0 && review === null && row.claimedAt === null) counts.other++;
    // 售后恢复资格可能保留之前的领取时间和终审结论，不能重复计为当前终审。
    else if ((row.status === 'eligible-extended' || row.status === 'expired') && claimed &&
             (review === 'approved' || review === 'revoked')) counts.other++;
    else return null;
  }
  return counts;
}

var growthRead = 0, growthController, growthTimer;
function stopGrowthRead(){
  growthRead++;
  clearTimeout(growthTimer);
  if (growthController) growthController.abort();
  growthController = null;
}
function loadGrowthAdmin(){
  stopGrowthRead();
  var read = growthRead, refresh = $('growthRefresh'), state = $('growthReadState'), target = $('growthAdmin');
  if (refresh === document.activeElement || target.contains(document.activeElement)) state.focus({preventScroll:true});
  refresh.hidden = false;
  refresh.disabled = true;
  state.textContent = '正在核对活动总览…';
  target.setAttribute('aria-busy','true');
  target.textContent = '';
  var options = {cache:'no-store'};
  if (typeof AbortController === 'function') {
    growthController = new AbortController();
    options.signal = growthController.signal;
  }
  function finish(message){
    clearTimeout(growthTimer);
    growthController = null;
    target.setAttribute('aria-busy','false');
    state.textContent = message || '活动总览未确认，请重新加载。';
    var retry = target.querySelector('button');
    refresh.hidden = !!retry;
    refresh.disabled = false;
    if (state === document.activeElement) (retry || refresh).focus();
  }
  function failed(){
    if (growthRead !== read) return;
    stopGrowthRead();
    failBox('growthAdmin', '活动总览加载失败，请重试，不要当作无活动数据。', loadGrowthAdmin);
    finish();
  }
  growthTimer = setTimeout(failed, API_TIMEOUT_MS);
  fetch('/admin/api/growth/overview',options).then(function(response){
    if (response.status !== 200 || response.redirected) throw Error('overview');
    return response.json();
  }).then(function(r){
    if (read !== growthRead) return;
    if (!r || r.ok !== true || !Array.isArray(r.eligibility)) return failed();
    var box = $('growthAdmin');
    var rel = r.relations;
    var st = r.activity;
    if (!r.ok || !st || ['open','ended','not_launched'].indexOf(st.state) < 0 || typeof r.launched !== 'boolean'
        || st.entranceVisible !== (st.state === 'open') || (st.state !== 'ended' && r.launched !== st.entranceVisible)
        || !isCount(r.codes) || !rel || !['total','bound','pendingReview','effective','invalid'].every(function(k){ return isCount(rel[k]); })
        || rel.total !== rel.bound + rel.pendingReview + rel.effective + rel.invalid
        || !Array.isArray(r.pendingReviewRelations) || r.pendingReviewRelations.length !== rel.pendingReview
        || !Array.isArray(r.pendingCases) || !Array.isArray(r.eligibility)
        || !Array.isArray(r.officialCodes) || r.officialCodes.length > r.codes
        || !r.officialCodes.every(function(c){ return c && c.official === true && typeof c.code === 'string' && c.code.trim(); })) {
      failBox('growthAdmin', r.msg || '活动总览加载失败，请重试，不要当作无活动数据。', loadGrowthAdmin); return;
    }
    var pendRel = r.pendingReviewRelations.length;
    var pendCase = r.pendingCases.length;
    var elig = r.eligibility.length;
    var h = '<div class="row"><div class="who"><div class="meta">活动状态</div><div>'
      + esc(st.state === 'ended' ? '活动已结束' : st.state === 'open' ? '活动进行中' : '活动暂未开放')
      + ' · 邀请码总数 ' + esc(r.codes || 0)
      + '</div></div></div>';
    h += '<div class="row"><div class="who"><div class="meta">邀请关系</div><div>总计 ' + esc(rel.total || 0)
      + ' · 已绑定 ' + esc(rel.bound || 0) + ' · 有效 ' + esc(rel.effective || 0)
      + ' · 待审 ' + esc(rel.pendingReview || 0) + ' · 无效 ' + esc(rel.invalid || 0)
      + '</div></div></div>';
    var review = growthReviews(r.eligibility);
    h += '<div class="row"><div class="who"><div class="meta">待处理</div><div>关系待审 ' + esc(pendRel)
      + ' · 售后待处理 ' + esc(pendCase) + ' · 永久 Pro 待终审 ' + (review ? review.pending : '未确认')
      + '</div></div></div>';
    h += '<div class="row"><div class="who"><div class="meta">永久 Pro 登记概况</div><div>'
      + (review ? '资格登记 ' + esc(elig) + ' · 终审已通过 ' + review.approved + ' · 已撤销 ' + review.revoked
        + ' · 其他登记 ' + review.other + '<div class="meta">总数包含待终审；其他登记含未领取、延期或过期记录，不代表可领取。</div>'
        : '资格记录不完整或状态不一致，请刷新核对。')
      + '</div></div></div>';
    var codes = r.officialCodes;
    h += '<h2 style="margin-top:14px">官方邀请码（' + esc(codes.length) + '）</h2>';
    if (!codes.length) h += '<p class="empty">暂无官方邀请码。</p>';
    codes.forEach(function(c){
      var codeStatus = c.disabledAt ? '已停用' : (c.expiresAt ? '到期时间 ' + fmtTime(c.expiresAt) : '未设置到期时间');
      h += '<div class="row"><div class="who"><div class="name">' + esc(c.code) + '</div><div class="meta">' + esc(codeStatus) + '</div></div></div>';
    });
    box.innerHTML = h;
    return review ? '本次读取：永久 Pro 待终审 ' + review.pending + '。' : '永久 Pro 终审统计未确认。';
  }).then(function(message){ if (read === growthRead) finish(message); }).catch(failed);
}
$('growthRefresh').onclick = loadGrowthAdmin;
window.addEventListener('pagehide',function(){
  stopGrowthRead();
  $('growthAdmin').textContent = '';
  $('growthReadState').textContent = '';
});
window.addEventListener('pageshow',function(event){ if (event.persisted) loadGrowthAdmin(); });

loadUsers();
loadAppeals();
loadProfileAppeals();
loadSupportInbox();
/* 论坛禁言原生入口（2026-12-13 补改线5）：先经 SSO 建立论坛站长会话，
   再读同一队列 /api/forum/admin/queue 的 muted，解封调同一 /admin/mute。 */
var forumMuteRead = 0, forumMuteTimer = null, forumMuteTick = null;
function forumMuteUnavailable(text){
  clearTimeout(forumMuteTimer);
  forumMuteTick = null;
  setPill('forum', 0);
  $('forumMute').textContent = '';
  $('forumMute').setAttribute('aria-busy', 'false');
  $('forumMuteState').textContent = text;
  $('forumMuteRefresh').textContent = '重新加载';
  $('forumMuteRefresh').disabled = false;
}
// 该只读投影需要 HTTP 状态和旧版服务的 Date 响应头；不改通用 api 或写入回执。
async function readForumMute(){
  var ctl = typeof AbortController === 'function' ? new AbortController() : null;
  var timeout, deadline = new Promise(function(resolve, reject){
    timeout = setTimeout(function(){
      reject(new Error('timeout'));
      if (ctl) ctl.abort();
    }, API_TIMEOUT_MS);
  });
  var previousTick = performance.now(), previousWall = Date.now();
  try {
    var request = fetch('/api/forum/admin/queue', { cache:'no-store', signal:ctl ? ctl.signal : undefined });
    var res = await Promise.race([request, deadline]);
    if (res.status === 401 || res.status === 403) throw new Error('reopen');
    if (res.status !== 200 || res.redirected) throw new Error('queue');
    var r = await Promise.race([res.json(), deadline]);
    if (!r || r.ok !== true || !Array.isArray(r.muted)) throw new Error('queue');
    // 旧服务只有秒级 HTTP Date；取该秒末尾作保守上界。不以本机绝对时钟替代。
    var asOf = r.mutedAsOf;
    if (asOf === undefined) {
      var header = res.headers.get('Date'), parsed = Date.parse(header);
      if (Number.isFinite(parsed) && new Date(parsed).toUTCString() === header) asOf = parsed + 999;
    }
    function millis(n){ return Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000; }
    if (r.mutedAsOf !== undefined && !millis(asOf)) throw new Error('clock');
    var seen = new Set(), next = Infinity;
    r.muted.forEach(function(m){
      if (!m || typeof m.user !== 'string' || !m.user || m.user.trim() !== m.user || seen.has(m.user.toLowerCase()) ||
          typeof m.permanent !== 'boolean' || !Number.isSafeInteger(m.rejects30d) || m.rejects30d < 0 ||
          (m.until !== null && !millis(m.until))) throw new Error('row');
      seen.add(m.user.toLowerCase());
      if (!m.permanent) {
        if (!millis(m.until)) throw new Error('deadline');
        if (!millis(asOf)) throw new Error('clock');
        next = Math.min(next, m.until - asOf);
      }
    });
    // 从发起查询开始逐段扣时。休眠/时钟前跳只会提前要求核对，回拨不能延寿。
    return { rows:r.muted, remaining:function(){
      var tick = performance.now(), wall = Date.now();
      next -= Math.max(tick - previousTick, wall - previousWall, 0);
      previousTick = tick; previousWall = wall;
      return next;
    } };
  } finally { clearTimeout(timeout); }
}
$('forumMuteRefresh').onclick = function(){ loadForumMute(true); };
document.addEventListener('visibilitychange', function(){ if (!document.hidden && forumMuteTick) forumMuteTick(); });
window.addEventListener('pageshow', function(){ if (forumMuteTick) forumMuteTick(); });
function loadForumMute(readOnly){
  var seq = ++forumMuteRead;
  clearTimeout(forumMuteTimer);
  forumMuteTick = null;
  setPill('forum', 0);
  $('forumMute').textContent = '';
  $('forumMute').setAttribute('aria-busy','true');
  $('forumMuteState').textContent = '正在核对禁言名单…';
  $('forumMuteRefresh').disabled = true;
  var ready = readOnly === true ? Promise.resolve() : api('/api/forum/sso-token', {}).then(function(so){
    return (so && so.loginPath) ? api(so.loginPath) : null;
  });
  return ready.then(function(){ if (seq === forumMuteRead) return readForumMute(); }).then(function(snapshot){
    if (seq !== forumMuteRead) return;
    forumMuteTick = function(){
      if (seq !== forumMuteRead) return;
      clearTimeout(forumMuteTimer);
      var ms = snapshot.remaining();
      if (ms <= 0) { forumMuteUnavailable('禁言期限可能已到，请刷新核对最新状态。'); return; }
      if (isFinite(ms)) forumMuteTimer = setTimeout(forumMuteTick, Math.min(2147483647, Math.ceil(ms)));
    };
    forumMuteTick();
    if (!forumMuteTick) return;
    var rows = snapshot.rows;
    $('forumMuteRefresh').disabled = false;
    $('forumMuteRefresh').textContent = '刷新名单';
    $('forumMuteState').textContent = rows.length ? '查询时共 ' + rows.length + ' 人被禁言' : '查询时无人被禁言。';
    $('forumMute').setAttribute('aria-busy', 'false');
    setPill('forum', rows.length);
    $('forumMute').innerHTML = rows.map(function(m){
      var until = m.permanent ? '永久禁言' : ('禁言到 ' + fmtTime(m.until) + '（北京时间）');
      return '<div class="row"><div class="who" style="min-width:0;overflow-wrap:anywhere"><div class="name">' + esc(m.user) + '</div><div class="meta">30 天驳回 ' + esc(m.rejects30d) + ' 次 · ' + esc(until) + '</div></div><button class="btn" data-unmute="' + esc(m.user) + '">解除禁言</button></div>';
    }).join('');
    var btns = $('forumMute').querySelectorAll('[data-unmute]');
    for (var i = 0; i < btns.length; i++) btns[i].onclick = function(){
      var u = this.getAttribute('data-unmute');
      showModal('解除论坛禁言', '确定解除账号 ' + u + ' 的论坛禁言吗？只清禁言状态，30 天内驳回计数保留。', { okText: '解除禁言', onOk: function(){
        api('/api/forum/admin/mute', { username: u, mode: 'clear' }).then(function(r2){
          if (r2 && r2.ok && r2.mute && r2.mute.permanent === false && r2.mute.until === null) { toast('已解除禁言：' + u); loadForumMute(); }
          else toast('未确认解除结果，请先刷新名单核对。');
        }).catch(function(){ toast('解除未成功，请稍后再试。'); });
      }});
    };
  }).catch(function(e){
    if (seq !== forumMuteRead) return;
    if (e && e.message === 'timeout') forumMuteUnavailable('读取禁言名单超时，请重新加载。');
    else if (e && e.message === 'clock') forumMuteUnavailable('缺少有效的服务端时间，暂时无法确认禁言名单。');
    else if (e && e.message === 'reopen') forumMuteUnavailable('请重新打开站长管理页，核对论坛登录状态。');
    else forumMuteUnavailable('暂时无法确认禁言名单，请重新加载。');
  });
}
loadForumMute();
loadLicense();
loadGenerated();
loadPayOrders();
loadAssistantApi();
loadGrowthAdmin();

/* 只滚动横向菜单：待办数字迟到、窗口变窄或历史恢复时，不打断正文阅读。
   在菜单内逐项 Tab 时优先显示焦点，不把人拉回已选项。 */
function revealNav(link){
  if (!link) return;
  var row = link.parentElement, box = row.getBoundingClientRect(), item = link.getBoundingClientRect();
  if (item.left < box.left) row.scrollLeft += item.left - box.left;
  else if (item.right > box.right) row.scrollLeft += item.right - box.right;
}
var navRow = document.querySelector('.adminnav .nrow');
function fitNav(){
  revealNav(navRow.contains(document.activeElement) ? document.activeElement : navRow.querySelector('a.on'));
}
navRow.addEventListener('focusin', fitNav);
window.addEventListener('pageshow', fitNav);
window.addEventListener('resize', fitNav);
if (window.ResizeObserver) {
  var navSize = new ResizeObserver(fitNav);
  navSize.observe(navRow);
  for (var n = 0; n < navRow.children.length; n++) navSize.observe(navRow.children[n]);
}

var viewScroll, focusedRoute;
function goToContent(focus){
  clearTimeout(viewScroll);
  var h = location.hash.slice(1), section = document.querySelector('.view.on');
  if (!section) return;
  var view = section.getAttribute('data-view'), heading;
  if (h === 'devices' || h === 'lic-devices') heading = $('lic-devices-h');
  else if (h === 'genkey') heading = $('genkey-card').querySelector('h2');
  else if (h === 'create') heading = $('create-card').querySelector('h2');
  else if (h === 'appeals-done') heading = $('appeals-done').previousElementSibling;
  else if (view === 'users' || view === 'orders') heading = $(view === 'users' ? 'users' : 'payOrders').parentElement.querySelector('h2');
  else heading = section.querySelector('h2');
  if (!heading || !section.contains(heading)) return;
  heading.style.scrollMarginTop = document.querySelector('.stickyhead').offsetHeight + 12 + 'px';
  if (focus) {
    focusedRoute = h;
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
  }
  heading.scrollIntoView({block:'start'});
}
$('skipView').onclick = function(){ goToContent(true); };

/* 分视图路由（站长 2026-10-26 13:25 令：功能拆开，一个页面只放一个功能）：
   hash 决定当前视图，刷新与直达都落在本视图；兼容旧锚点——控制台内嵌站长页
   跳转所用的 #users / #lic-user / #lic-overview / #payOrders / #appeals 在此映射。 */
var VIEW_ALIAS = { 'users': 'users', 'create': 'users', 'license': 'license', 'lic-user': 'license', 'lic-plan': 'license', 'genkey': 'license', 'orders': 'orders', 'payOrders': 'orders', 'profileAppeals': 'profileAppeals', 'profile-appeals': 'profileAppeals', 'appeals': 'appeals', 'appeals-done': 'appeals', 'rebind': 'rebind', 'bans': 'bans', 'lic-overview': 'bans', 'devices': 'bans', 'lic-devices': 'bans', 'support': 'support', 'supportInbox': 'support', 'forum': 'forum', 'forumMute': 'forum', 'growth': 'growth', 'growthAdmin': 'growth', 'api': 'api', 'assistantApi': 'api' };
function applyView(){
  var h = (location.hash || '').replace(/^#/, '');
  var v = VIEW_ALIAS[h] || 'users';
  var secs = document.querySelectorAll('.view');
  for (var i = 0; i < secs.length; i++) secs[i].className = 'view' + (secs[i].getAttribute('data-view') === v ? ' on' : '');
  var links = document.querySelectorAll('.adminnav a[data-nav]');
  var primary = null, k, key = h === 'lic-devices' ? 'devices' : h;
  for (k = 0; k < links.length; k++) if (links[k].getAttribute('data-nav') === key) primary = links[k];
  if (!primary) for (k = 0; k < links.length; k++) if (links[k].getAttribute('data-nav') === v) primary = links[k];
  for (k = 0; k < links.length; k++) links[k].className = (links[k] === primary ? 'on' : '');
  if (primary && v === 'profileAppeals') primary.scrollIntoView({block:'nearest',inline:'nearest'});
  if (v === 'license' || v === 'bans') resetFolds();
  for (k = 0; k < links.length; k++) {
    if (links[k] === primary) links[k].setAttribute('aria-current','page');
    else links[k].removeAttribute('aria-current');
  }
  revealNav(primary);
  clearTimeout(viewScroll);
  viewScroll = setTimeout(function(){
    if (focusedRoute === h && document.querySelector('.view.on h2[tabindex="-1"]:focus')) return;
    if (h === 'devices' || h === 'lic-devices' || h === 'genkey' || h === 'create' || h === 'appeals-done') goToContent(false);
    else window.scrollTo(0, 0);
  }, 0);
}
/* 返回与历史口径（P2-028，站长 2026-10-26 13:50 亲报「返回按钮呢」）：切视图只替换
   当前历史条目、不新增——浏览器后退一次即离开本页，不在各功能页之间打转；
   「← 返回」优先回进来之前的那一页（同源来路且有历史时走 history.back），
   无来路记录时回控制台根（冷入口落点按 P2-027 归一到控制台首页）。 */
var backBtn = $('btnAdminBack');
if (backBtn) backBtn.addEventListener('click', function(e){
  e.preventDefault();
  var sameOriginRef = false;
  try { sameOriginRef = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (err) {}
  if (sameOriginRef && history.length > 1) history.back(); else location.href = '/';
});
var navAs = document.querySelectorAll('.adminnav a[data-nav]');
for (var ni = 0; ni < navAs.length; ni++) navAs[ni].addEventListener('click', function(e){
  e.preventDefault();
  var nv = this.getAttribute('data-nav');
  /* replaceState 在受限 webview/沙箱里可抛异常（2026-11-13 修）：一旦抛在
     applyView() 之前，页签点击即死（preventDefault 已拦住默认跳转）。
     失败时改走 location.hash（触发 hashchange 同样切视图），视图切换本身不死。 */
  if (location.hash !== '#' + nv) {
    try { history.replaceState(null, '', '#' + nv); }
    catch (err) { try { location.hash = '#' + nv; } catch (err2) {} }
  }
  applyView();
  if (e.detail === 0) goToContent(true);
});
window.addEventListener('hashchange', applyView);
applyView();
</script>
</body>
</html>`;
}

module.exports = { adminPageHtml };
