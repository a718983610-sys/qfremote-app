'use strict';

// 垫片：说明书正文只由 api-manual.cjs 生成。后面的传输附录是接入示例，
// 不是第二份规格。不写「不限」，也不再用旧警告句。
const { buildManual } = require('../product-session/api-manual.cjs');

// 只读取公开字段。禁止把 generateKey 的明文、台账哈希或主机票据拼进下载文件。
const HELP = {
  'app.open': '打开主机支持的程序，params.path 为可执行文件路径',
  'app.close': '关闭当前用户的 QFRemote 客户端，可用 params.process_id 限定进程',
  'ui.click': '点击，params.target 使用 automation_id、name 或 x 与 y',
  'ui.input': '输入文字，params.text 为内容，params.target 为目标控件',
  'ui.snapshot': '读取当前画面，params 使用 {}',
  'ui.tree': '读取界面控件树，params 使用 {}',
  'script.run': '运行主机支持的脚本，params.script 为脚本路径',
  'file.read': '读取工作区文件，params.path 为路径',
  'file.write': '写工作区文件，params.path 为路径，params.content_b64 为 Base64 内容',
  'sys.info': '读取设备信息',
  'sys.ping': '测试主机通道',
  'sys.reset': '重置主机任务队列，可能中断进行中的任务',
  'sys.handshake': '服务端自动建立签名握手，接入方无需自行提交',
  'lea.pause': '暂停本机助手',
  'lea.resume': '恢复本机助手',
  'lea.revoke-all-keys': '本机撤销全部密钥，服务端撤销请用控制台',
  'lea.authorize-dangerous': '请求主机确认危险操作',
  'lea.revoke-dangerous-consent': '撤回主机危险操作授权',
  'emergency_stop.recover': '紧急停控恢复专用，须由本人走恢复票据流程',
};

function apiBase(base) {
  if (base) {
    try {
      const url = new URL(base);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.origin + '/api/lea/v1';
    } catch (e) { /* 未配置可信站点时使用产品默认地址 */ }
  }
  return 'https://app.qfremote.top/api/lea/v1';
}

function canonicalInput({ record, permissions, pro, secret } = {}) {
  record = record || {};
  const isPro = (pro === undefined ? record.pro : pro) === true;
  const quotaLimit = typeof record.quota_limit === 'number' && isFinite(record.quota_limit) ? record.quota_limit : null;
  const quotaRemaining = typeof record.quota_remaining === 'number' && isFinite(record.quota_remaining) ? record.quota_remaining : null;
  const stored = quotaLimit != null || quotaRemaining != null;
  return {
    account: record.account_id,
    deviceId: record.device_scope,
    id: record.key_id,
    permissions,
    pro: isPro,
    expired: record.status === 'expired',
    expiresAt: typeof record.expires_at === 'number' && isFinite(record.expires_at) ? record.expires_at : null,
    quotaSource: stored ? 'STORED' : 'NO_TABLE',
    quotaTotal: quotaLimit != null ? quotaLimit : quotaRemaining,
    secret,
  };
}

function describeManual(input) {
  const built = buildManual(canonicalInput(input || {}));
  if (!built.ok) return { ok: false, code: built.code || 'VALIDATION', reconstructed: true };
  return {
    ok: true,
    reconstructed: true,
    manualFile: built.fileName,
    fingerprint: built.fingerprint,
    version: built.version,
    warning: built.warning,
  };
}

function storedQuotaLine(record) {
  const parts = [];
  if (typeof record.quota_limit === 'number' && isFinite(record.quota_limit)) parts.push('quota_limit ' + record.quota_limit);
  if (typeof record.quota_used === 'number' && isFinite(record.quota_used)) parts.push('quota_used ' + record.quota_used);
  if (typeof record.quota_remaining === 'number' && isFinite(record.quota_remaining)) parts.push('quota_remaining ' + record.quota_remaining);
  return parts.join('    ');
}

function buildKeyManual({ record, permissions, pro, commands, base, secret } = {}) {
  const built = buildManual(canonicalInput({ record, permissions, pro, secret }));
  if (!built.ok) return '';
  const root = apiBase(base);
  const settings = (permissions && permissions.settings) || permissions || {};
  const items = Object.fromEntries(Object.entries(settings.items || {}).filter(([, v]) => typeof v === 'boolean'));
  const identity = { key_id: record.key_id, account_id: record.account_id, device_id: record.device_scope };
  const isPro = (pro === undefined ? record.pro : pro) === true;
  const quotaLine = storedQuotaLine(record);
  const fields = [
    '传输附录：下面是接入传输示例，不是第二份规格。',
    'QFRemote 3.0 个人 API 接入说明书',
    '说明书不含密钥明文。不要把密钥写入网址、源码、日志或公开聊天。无需交付账号密码或登录 Cookie。',
    '',
    '一、核对本次绑定',
    JSON.stringify(identity),
    '状态 ' + record.status + '    Pro ' + (isPro ? '有效' : '未生效'),
    'expires_at ' + (record.expires_at == null ? '未设置' : new Date(record.expires_at).toISOString()),
    quotaLine,
    'scopes ' + JSON.stringify(record.scopes || []),
    '权限快照 ' + JSON.stringify({ master: settings.master, items, dangerousConfirmation: items.dangerousConfirmation === true }),
    '账号设置随换钥保留。总开关 master 关闭即停用，单项 false 表示关闭。Pro、权限与额度以 GET /me 当前返回为准。',
    'Pro 到期且密钥仍有效时可用普通快照。视频走 /control/stream，普通命令走 /execute。',
    '',
    '二、接入及请求格式',
    '接口根地址 ' + root,
    '每次请求都要设置 Authorization: Bearer <密钥>、X-QFR-Timestamp（当前 Unix 秒，误差不超过 60 秒）、',
    'X-QFR-Nonce（每次随机生成，至少 8 字符）和 X-QFR-Request-Id（建议 32 位随机十六进制）。',
    'POST 使用 Content-Type: application/json。执行和批量还需 Idempotency-Key，建议 32 位随机十六进制。',
    '同一操作的重试保留幂等键和原请求内容，其他请求头重新生成。不同操作必须更换幂等键。',
    'GET /me 读取本钥 record、permissions 和 manual，先核对 key_id、account_id、device_scope 及 status。',
    'GET /devices/{device_id}/status 查询这台设备的状态，路径参数须 URL 编码。',
    'POST /execute 执行单条命令。可选 timeout_ms 为 1 到命令上限之间的整数。示例',
    JSON.stringify({ device_id: identity.device_id, command: 'ui.snapshot', params: {} }),
    'POST /batches 批量执行 1 到 20 步。示例',
    JSON.stringify({ device_id: identity.device_id, steps: [{ command: 'sys.ping', params: {} }, { command: 'ui.tree', params: {} }] }),
    'POST /execute 可带 Prefer: respond-async。HTTP 202 只说明已受理或结果待查，不能据此报告操作成功。',
    'GET /jobs/{job_id} 读取 job.status 和结果。PENDING 或 RUNNING 时稍后再查，SUCCEEDED 表示成功。',
    '若结果 UNKNOWN、DISPATCH_TIMEOUT 或网络中断，请先核对任务和实际画面，避免重复点击、输入或写入。',
    'POST /jobs/{job_id}/cancel 取消未执行任务，已经送到设备的动作无法撤回。',
    'POST /reconnect/issue 携带 device_id 和 session_id（sess- 后接 16 个小写十六进制字符），取一次性重连票据。',
    '意外断线后 POST /reconnect/resume，直接提交原票据 JSON，无需 Bearer。票据有效期 300 秒，使用后作废。',
    '恢复后只连接原 device_id。票据失效时用有效密钥重新接入，主动断开后停止自动重连。',
    '',
    '三、同一把密钥的持续控制',
    'POST /control/connect 连接这一台电脑。channel 可填 auto、video 或 snapshot。推荐 auto。',
    JSON.stringify({device_id:identity.device_id,channel:'auto'}),
    '检查返回的 key_id、device_id、channel 和 control_id。initial_frame_complete 为 false 时首帧仍在路上。',
    '以下 /control/ 请求均须额外带 X-QFR-Control-Id，值为上一步的 control_id。旧连接的编号不得用于新连接。',
    'POST /control/keepalive 发 {}，按 keepalive_ms 周期续租，通常 30 秒一次。切换通道时以最新 channel 为准。',
    'GET /control/stream 订阅 video 通道，按行解析 NDJSON。只绘制 type=frame 且 frame.current 和 frame.complete 都为 true 的画面。',
    'type=heartbeat 和 state 是保活与状态通知，不是画面。目标 60 帧，实际速率随主机和网络变化。格式为完整瓦片画面，非 H.264。',
    'SDK 默认协商 X-QFR-Frame-Format: rect-refs-v1 并自动还原完整图块。自行读流可不传此头，逐帧接收独立画面。协商规则见 SDK 的 README。',
    'GET /control/frame 请求快照。current=false 或 complete=false 表示历史图，不能用作刚完成操作的证据。',
    '连续快照需要明确选择。SDK 使用 client.frames({snapshotIntervalMs:1000})，每张新序号的当前完整快照计一次。只看视频用 client.frames()。',
    '连接声明 conditional_snapshots=true 后，普通通道可 GET /control/frame?after_seq=0，以后传上张 frame.seq。unchanged=true 不扣次，换会话从 0 开始。',
    '画面总开关 screen 管理所有画面。screenshot 控制 /execute 的 ui.snapshot，snapshot 控制 /control/frame 和 ui.tree，video 控制 /control/stream。关闭其中一项不会同时关闭其他两项。',
    'POST /control/input 发单次键鼠，opId 每个动作唯一。kind 为 key、key-down 或 key-up 时带整数 code 1 到 255。',
    'kind 为 move、click、down、up、wheel 时带屏幕像素 x 和 y，wheel 另带非零 deltaY，正值向下。示例',
    JSON.stringify({kind:'move',x:12,y:20,opId:'replace-with-fresh-uuid',awaitReceipt:false}),
    'HTTP 202 表示已发出或待确认。仅 numbered_input=true 的宿主支持编号回执，GET /control/receipt?opId=原编号 查询。',
    '最后一次额度用完后不再发送新操作。可在 60 秒内凭原 control_id 和 opId 查询最后一次异步编号输入回执，主动关闭或撤钥后不可再查。',
    '无编号回执时 hostAck=false，不要自动重放。hostReceipt=true 也只表示宿主确认，界面结果需要另外核对。',
    'POST /control/close 发 {} 主动断开。USER_DISCONNECT 或 USER_TAKEOVER 必须停止重连。网络中断可重订阅，QFR_CONTROL_GONE 时重新连接原设备。',
    'QFR_BRIDGE_UNAVAILABLE 或 QFR_BRIDGE_NOT_BOUND 时，仍可用 /execute 执行可用的普通命令。不要向公开接口提供内部桥令牌。',
    '按次计费的套餐每个下发的命令或批量步骤、控制输入、成功取得的控制快照各消耗一次。查询任务、续租和视频帧不按帧扣次。',
    '',
    '四、服务端命令清单',
    '每行列出命令、所需授权、默认与最长超时（毫秒）、用途。实际操作还取决于当前开关和主机支持范围。',
    'params 为 JSON 对象。ui.click 和 ui.input 的 params.dangerous 为 true 时也按危险命令处理。',
    'dangerousConfirmation 开启时，危险操作须经用户确认后在请求体顶层传 confirmed 为 true。保留主机自身的确认流程。',
    ...Object.entries(commands || {}).map(([name, spec]) => [
      name, spec.scope, spec.dangerous ? '危险' : '普通',
      spec.timeoutMs + '/' + spec.maxTimeoutMs, HELP[name] || '',
    ].join('    ')),
    '',
    '五、连接示例',
    '将密钥通过密钥管理器注入环境变量 QFR_API_KEY。以下示例使用 Node.js 18 以上版本，保存为 check.mjs 后运行 node check.mjs。',
    '示例会发一次 sys.ping 并消耗相应额度。若系统命令权限关闭，可只运行到 GET /me 核对绑定。',
    '',
    "import { randomUUID } from 'node:crypto'",
    'const base = ' + JSON.stringify(root),
    'const expected = ' + JSON.stringify(identity),
    'const secret = process.env.QFR_API_KEY',
    "if (!secret) throw Error('缺少 QFR_API_KEY')",
    'async function call(path, body) {',
    "  const headers = { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json',",
    "    'X-QFR-Timestamp': String(Math.floor(Date.now()/1000)),",
    "    'X-QFR-Nonce': randomUUID(), 'X-QFR-Request-Id': randomUUID() }",
    "  if (body) Object.assign(headers, { 'Idempotency-Key': randomUUID(), Prefer: 'respond-async' })",
    "  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers,",
    "    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000) })",
    '  const data = await res.json()',
    '  if (!res.ok || !data.ok) throw Error(data.code || String(res.status))',
    '  return { data, status: res.status }',
    '}',
    "const { data: { record } } = await call('/me')",
    "if (record.key_id !== expected.key_id || record.account_id !== expected.account_id ||",
    "    record.device_scope !== expected.device_id || record.status !== 'active') throw Error('请核对密钥和说明书')",
    "const { status, data } = await call('/execute', { device_id: expected.device_id, command: 'sys.ping', params: {} })",
    'if (status === 202) {',
    "  console.log('job_id', data.job_id)",
    '  for (let i = 0; i < 12; i++) {',
    '    await new Promise(resolve => setTimeout(resolve, Math.min(100 * 2 ** i, 1500)))',
    "    const { data: { job } } = await call('/jobs/' + encodeURIComponent(data.job_id))",
    '    console.log(job.status)',
    "    if (!['PENDING','RUNNING'].includes(job.status)) break",
    '  }',
    "} else console.log('sys.ping', data.result?.code || status)",
    '',
    '六、到期、换钥与撤销',
    '收到 QFR_API_KEY_EXPIRED、QFR_API_KEY_REVOKED 时停止使用旧钥。QFR_QUOTA_EXHAUSTED 表示剩余额度不足。',
    '额度归零时停止提交新操作。用户购买新套餐后在原账号的 API 设置中选择换钥，沿用原设备与账号权限。',
    '换钥步骤为关旧钥、填新钥、重连、验证。',
    '1. 停止旧客户端和自动重试。用户选择换钥，成功时服务端同时使旧密钥与旧重连票据失效，无需预先单独撤销。',
    '2. 安全替换 QFR_API_KEY 和整份新说明书，清除旧凭据和旧票据。额度按新钥重新计算。',
    '3. 重连说明书中的同一台设备，无需重新绑机。',
    '4. GET /me 核对新 key_id、device_scope、权限、Pro、到期时间和余额，再按需运行示例。',
    '',
    '以下接口仅供账号本人在控制台使用，需要登录会话。',
    'GET /keys 列出密钥、可选设备与可用订单。POST /keys 生成密钥，换钥时增加 replace_key_id。有多张订单时须选定一张并传 order_id。示例',
    JSON.stringify({ replace_key_id: identity.key_id, device_id: identity.device_id }),
    'GET /keys/{key_id}/manual 重新获取说明书。GET /permissions 读取当前权限，POST /permissions 保存设置。',
    'POST /keys/{key_id}/revoke 立即撤销本钥。POST /keys/revoke-all 会撤销本账号所有密钥。',
  ];
  return built.manual + fields.join('\n') + '\n';
}

module.exports = { buildKeyManual, describeManual };
