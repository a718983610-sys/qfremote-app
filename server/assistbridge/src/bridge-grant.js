'use strict';

// Device-bound bridge grant. A token opens only the node it names.
// The secret is returned once, beside a manual that does not contain it.
// No mailbox, no real address, no live host.

const { isValidNodeId } = require('./config');
const { TokenStore } = require('./tokens');

function decideOpenGrant(rec, { nodeId, now = Date.now() } = {}) {
    if (!rec) return { allow: false, status: 401, code: 'missing-token' };
    if (rec.revoked === true) return { allow: false, status: 403, code: 'token-revoked' };
    if (Number.isFinite(rec.expiresAt) && now >= rec.expiresAt) {
        return { allow: false, status: 401, code: 'token-expired' };
    }
    if (rec.role !== 'assistant') return { allow: false, status: 403, code: 'role-forbidden' };
    if (!isValidNodeId(nodeId)) return { allow: false, status: 400, code: 'bad-nodeId' };
    if (typeof rec.boundNodeId === 'string' && rec.boundNodeId.length > 0 && rec.boundNodeId !== nodeId) {
        return { allow: false, status: 403, code: 'token-device-mismatch' };
    }
    const legacyUnbound = typeof rec.boundNodeId !== 'string' || rec.boundNodeId.length === 0;
    if (legacyUnbound) {
        return { allow: false, status: 403, code: 'token-unbound', legacyUnbound: true };
    }
    return { allow: true, legacyUnbound: false, code: 'device-bound' };
}

function manualText(id, nodeId) {
    return [
        'QFRemote 桥接设备说明书',
        '状态：未部署。不要对现网执行。',
        '令牌编号：' + id,
        '只放行这一台设备：' + nodeId,
        '秘密只在生成时出现一次。这份说明书不含秘密。',
        '没令牌、过期、撤销、或拿去开另一台设备，都会被拒绝。',
        '内置通道优先。内置不可用时，父线批一次，只用这一步，用完切回内置。',
        '浏览器里的 QFR 远程只是辅助，不是主通道。',
    ].join('\n');
}

function issueDeviceToken(store, { role, nodeId, ttlMs, now = Date.now() } = {}) {
    if (role !== 'assistant' && role !== 'view') return { ok: false, code: 'role-forbidden' };
    if (!isValidNodeId(nodeId)) return { ok: false, code: 'bad-nodeId' };
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 7 * 24 * 60 * 60 * 1000) {
        return { ok: false, code: 'bad-ttl' };
    }
    const { record, plaintext } = TokenStore.generate(role, { boundNodeId: nodeId, expiresAt: now + ttlMs });
    store.add(record);
    const manual = manualText(record.id, nodeId);
    return {
        ok: true,
        id: record.id,
        secret: plaintext,
        shownOnce: true,
        manual,
        containsSecret: manual.includes(plaintext),
    };
}

function downloadManual(store, plaintext) {
    const rec = store.verify(plaintext);
    if (!rec) return { ok: false, code: 'NOT_FOUND' };
    const manual = manualText(rec.id, rec.boundNodeId || '');
    return { ok: true, manual, containsSecret: manual.includes(plaintext) };
}

function migrateIssuedToken(store, { id, nodeId } = {}) {
    if (!store || typeof store.findById !== 'function' || typeof store.bindNode !== 'function') {
        return { ok: false, code: 'store-unsupported' };
    }
    if (!isValidNodeId(nodeId)) return { ok: false, code: 'bad-nodeId' };
    const rec = store.findById(id);
    if (!rec) return { ok: false, code: 'NOT_FOUND' };
    if (rec.role !== 'assistant' && rec.role !== 'view') return { ok: false, code: 'role-forbidden' };
    const bound = store.bindNode(id, nodeId);
    if (!bound.ok) return bound;
    return {
        ok: true,
        id,
        boundNodeId: nodeId,
        already: bound.already === true,
        migrated: bound.migrated === true,
        note: '已发令牌必须由父线写明这一台设备后才能开会话。迁移不轮换秘密，也不打印明文。没绑定的旧 assistant 令牌一律拒绝。',
    };
}

function migrateCurrentComputer(store, { nodeId, ids, ttlMs, now = Date.now(), expectCount } = {}) {
    if (!store || typeof store.findById !== 'function' || typeof store.bindAssistants !== 'function') {
        return { ok: false, code: 'store-unsupported' };
    }
    if (!isValidNodeId(nodeId)) return { ok: false, code: 'bad-nodeId' };
    if (!Array.isArray(ids) || ids.length !== 3) return { ok: false, code: 'not-three' };
    if (ids.some((id) => typeof id !== 'string') || new Set(ids).size !== 3) {
        return { ok: false, code: 'duplicate-id' };
    }
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 7 * 24 * 60 * 60 * 1000) {
        return { ok: false, code: 'bad-ttl' };
    }
    if (Number.isFinite(expectCount)) {
        const loaded = typeof store.count === 'function' ? store.count() : NaN;
        const disk = typeof store.diskCount === 'function' ? store.diskCount() : loaded;
        if (loaded !== expectCount || disk !== expectCount) return { ok: false, code: 'count-mismatch' };
    }
    for (const id of ids) {
        const rec = store.findById(id);
        if (!rec) return { ok: false, code: 'NOT_FOUND' };
        if (rec.role === 'view') return { ok: false, code: 'view-untouched' };
        if (rec.role !== 'assistant') return { ok: false, code: 'role-forbidden' };
        if (typeof rec.boundNodeId === 'string' && rec.boundNodeId.length > 0 && rec.boundNodeId !== nodeId) {
            return { ok: false, code: 'already-bound-elsewhere', boundNodeId: rec.boundNodeId };
        }
    }
    const expiresAt = now + ttlMs;
    const bound = store.bindAssistants(ids.map((id) => ({ id, nodeId, expiresAt })));
    if (!bound.ok) return bound;
    return {
        ok: true,
        code: 'migrated',
        ids: bound.ids,
        expiresAt: bound.expiresAt,
        nodeId: bound.nodeId,
    };
}

module.exports = { decideOpenGrant, manualText, issueDeviceToken, downloadManual, migrateIssuedToken, migrateCurrentComputer };
