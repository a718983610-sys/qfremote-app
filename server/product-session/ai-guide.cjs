'use strict';

// 分工：这是快速通道权益指南，不是 API 密钥说明书。
// 密钥说明书只走 server/ext/product-session/api-manual.cjs。两边正文不合并。

function loadGate() {
    try { return require('./fast-lane-gate.js'); }
    catch (e) { return require('../assistbridge/src/fast-lane-gate.js'); }
}

const { decideFastLane, claimFromProState, mintTicket } = loadGate();

function buildAiGuide({ account, deviceId, pro, now = Date.now(), base = '' } = {}) {
    const claim = claimFromProState(pro, now, { account, deviceId });
    const decision = decideFastLane(claim, now);
    const lines = [
        'QFRemote 外部 AI 控制指南',
        '账号：' + (account || ''),
        '设备：' + (deviceId || ''),
        '秘密不在这份指南里。不要把秘密写进日志或说明书。',
        '基址：' + base,
        '画面接口和快照不是一回事。连续截屏不是视频流。',
        '窄条不能当成全屏。旧帧不能当成新帧。没有宿主回执就不能当成功。',
        '断线松开全部按键。过期动作不重放。用户正在操作时自动指令暂停。',
        '输入字段：kind=click/move/down/up 带 x,y（像素，按屏幕坐标）；kind=wheel 带 x,y 和 deltaY（正数向下滚、负数向上滚，1=一格，±120 也折算为一格）；key-down/key-up 带 code（1–255）。',
        '组合键：/session/:id/key 用 kind=combo、modifiers:[17]、vk:84 表示 Ctrl+T（17=Ctrl，84=T）；也可在快速输入里按 key-down/key-up 顺序发同一组按键。',
    ];
    if (!decision.allow) {
        lines.push(
            '当前权益：普通快照控制。功能和以前的快照控制一样。',
            '快速通道是 Pro 权益：持续画面订阅、键鼠独立并行、快速 batch、会话复用恢复。',
            '这份指南不写绕过办法。改请求头、改本地标记、拿旧令牌，都不能打开快速通道。',
            '取最新完整帧：GET /session/:id/frame/latest 。这是完整帧，不是实时视频。',
            '单次操作：POST /session/:id/ai/op ，带操作编号。普通通道写入后返回 202 SENT_UNCONFIRMED。写入不代表主机执行，结果不明时请核对画面，不要自动重发。',
        );
        return { tier: 'snapshot', fast: false, guide: lines.join('\n') };
    }
    lines.push(
        '当前权益：Pro。模式：' + decision.mode + '。',
        '权益由服务端核验。到期或撤销后，快速通道马上停下，按键松开，回到普通快照。重新开通后可以再建立。',
        '权益票由扩展服务签发。桥只核验签名。票里没有 API 秘密。',
        '画面通道由服务端按当前联网权益裁决。有效 Pro 首次连接会收到 409 CHANNEL_CHOICE_REQUIRED（ask=true, choices=[video,snapshot]），必须先询问用户走“快速视频流”还是“快照流”，再 POST /session/:id/fast/open 带 {channel:"video"} 或 {channel:"snapshot"}。禁止不询问默认开视频，也禁止视频被拒后静默改截图。',
        '普通会员、Pro 已过期或已撤销不询问：直接 POST /session/:id/fast/open 会返回快照通道和原因码 NOT_PRO / PRO_EXPIRED / PRO_REVOKED。同一把绑定密钥不更换；每次连接仍须通过当前签名权益快照与绑定校验，请求头或本地 proActive 无效。',
        'POST /session/:id/fast/open 打开已选通道。服务器必须具备当前权益及绑定校验；缺失返回 ENTITLEMENT_UNAVAILABLE。',
        'GET /session/:id/fast/stream 持续 NDJSON 瓦片合成流；每个 frame 记录包含按顺序绘制的完整画面矩形。背压跳过旧帧，断流或画面失效时不返回假完整帧。当前不是原生视频编码，video=false。',
        'GET /session/:id/frame/latest 最新完整帧。GET /session/:id/frame/region 指定区域。GET /session/:id/frame/seq/:n 按帧序号。',
        'POST /session/:id/frame/keyframe 请求关键帧。',
        'POST /session/:id/fast/input 和 POST /session/:id/fast/batch 走独立输入通道。batch 按顺序执行，可设前置画面、超时、取消，遇错停止。',
        '支持编号回执的主机可在 fast/input 传 awaitReceipt=false 或 Prefer: respond-async。收到 202 时使用 GET /session/:id/fast/receipt?opId=原编号 查询，不要当成操作完成。',
        '快速输入支持 kind=click/move/down/up/key-down/key-up/key/wheel；同一会话的输入自动排队串行，不再因上一条等待宿主回执直接 409 INPUT_BUSY。',
        '权益票是短时凭证；已绑定同一账号/设备/密钥且联网核验仍为 Pro 的快速通道不会因票到期被踢；新请求仍需扩展服务签发的有效票，撤销或到期后立即停止。',
        'POST /session/:id/fast/pause 暂停远程操作。POST /session/:id/fast/close 断开并松开按键。断线后不重放过期动作。',
        '重连前核对设备归属和会话仍然有效，不重新握手，不重放旧动作。',
        '如果运行环境只能接收快照，打开时声明 transport=snapshot。响应 video 为 false，码是 SNAPSHOT_NOT_VIDEO。这是兼容模式，不是原生实时视频。',
        '错误码：CHANNEL_CHOICE_REQUIRED、BAD_CHANNEL、FAST_LANE_PRO_REQUIRED、FAST_LANE_REVOKED、ENTITLEMENT_EXPIRED、STRIP_NOT_FULL、STALE_SEQ、RECEIPT_NOT_HOST、USER_TAKEOVER、USER_DISCONNECT、EXPIRED_ACTION、WRONG_DEVICE。',
    );
    return { tier: decision.mode, fast: true, guide: lines.join('\n') };
}

function toolsFor(pro, now = Date.now()) {
    const decision = decideFastLane(claimFromProState(pro, now), now);
    const tools = [
        { name: 'frame_latest', tier: 'snapshot', video: false },
        { name: 'snapshot_op', tier: 'snapshot', needsHostReceipt: true, video: false },
    ];
    if (!decision.allow) return { fast: false, fallback: 'snapshot', tools };
    return {
        fast: true,
        mode: decision.mode,
        tools: tools.concat([
            { name: 'fast_open', tier: 'pro' },
            { name: 'fast_stream', tier: 'pro', continuousFrames: true, video: false },
            { name: 'fast_input', tier: 'pro', needsHostReceipt: true },
            { name: 'fast_batch', tier: 'pro', needsHostReceipt: true },
            { name: 'fast_close', tier: 'pro' },
        ]),
    };
}

function issueEntitlement({ pro, now = Date.now(), account, deviceId, keyId, secret } = {}) {
    const claim = claimFromProState(pro, now, { account, deviceId, keyId });
    const decision = decideFastLane(claim, now);
    if (!decision.allow) return { ok: true, fast: false, fallback: 'snapshot', code: decision.code, ticket: null };
    try {
        return { ok: true, fast: true, mode: decision.mode, code: 'pro', ticket: mintTicket(claim, secret), fallback: null };
    } catch (e) {
        return { ok: false, fast: false, fallback: 'snapshot', code: e.code || 'ENTITLEMENT_UNAVAILABLE', ticket: null };
    }
}

module.exports = { buildAiGuide, toolsFor, issueEntitlement };
