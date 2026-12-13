import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { AuditLog, CredentialRegistry, RequestJournal, GatewayError, digest } from './storage.mjs';
import { EntitlementGate } from './pe1-adapter.mjs';

export function shape(object, required, optional = []) {
  if (!object || typeof object !== 'object' || Array.isArray(object) || Object.keys(object).some(k => ![...required, ...optional].includes(k)) ||
      required.some(k => !Object.hasOwn(object, k))) throw new GatewayError('INVALID_ARGUMENTS', 400);
}
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

export class Gateway {
  // 补改线3 API即权限衔接（OPS-09）：凭证校验是唯一门、门后零二次确认
  // （confirmationRequired 恒 false）；entitlement 可选注入 PE1 authorize
  // 四态门——注入后 connect/action 在派发前过 guardProtectedOperation，
  // DENY/UNKNOWN/UNAVAILABLE 一律 fail-closed 且零派发；未注入时保持
  // 既有合成原型行为（凭证库限制值仍逐次校验，撤权即断，见 run()）。
  constructor({ root, adapter, now = Date.now, idleMs = 120000, maxSessionMs = 1800000, standbyMs = 86400000, reconnectMs = 250, commandMs = 250, entitlement = null }) {
    this.entitlement = entitlement instanceof EntitlementGate ? entitlement
      : (entitlement && typeof entitlement.authorize === 'function' ? new EntitlementGate({ authorize: entitlement.authorize }) : null);
    this.registry = new CredentialRegistry(root, now); this.audit = new AuditLog(root, now); this.journal = new RequestJournal(root);
    this.adapter = adapter; this.now = now; this.idleMs = idleMs; this.maxSessionMs = maxSessionMs; this.standbyMs = standbyMs;
    this.reconnectMs = reconnectMs; this.commandMs = commandMs; this.sessions = new Map(); this.tail = Promise.resolve();
  }
  // Single writer for local prototype. Cross-process/distributed execution is not implemented.
  serialize(fn) { const result = this.tail.then(fn); this.tail = result.catch(() => {}); return result; }
  log(ctx, action, result, extra = {}) { this.audit.append({ ...ctx, action, result, ...extra }); }
  async run(token, deviceId, action, fn, extra = {}) {
    let ctx = { deviceId: typeof deviceId === 'string' ? deviceId : null };
    try {
      ctx = this.registry.validate(token, deviceId);
      this.log(ctx, action, 'VALIDATED', extra);
      return await fn(ctx);
    } catch (error) {
      if (error instanceof GatewayError) ctx = { ...ctx, ...error.details };
      if (['AUTH_REVOKED', 'CREDENTIAL_EXPIRED', 'ACCOUNT_BANNED', 'ACCOUNT_DISABLED', 'MEMBERSHIP_RESTRICTED', 'CREDENTIAL_STORE_UNAVAILABLE'].includes(error.code)) {
        for (const s of this.sessions.values()) if (s.credentialId === ctx.credentialId || s.id === extra.sessionId) {
          await this.adapter.disconnect(s.handle); s.handle = null;
        }
      }
      this.log(ctx, action, error.code || 'INTERNAL_ERROR', extra);
      throw error;
    }
  }
  async guardEntitlement(ctx, operation, sessionId = null) {
    if (!this.entitlement) return;
    await this.entitlement.guardProtectedOperation({ subject: ctx.subject, credentialId: ctx.credentialId, deviceId: ctx.deviceId, operation, sessionId });
    this.log(ctx, operation, 'ENTITLEMENT_ALLOW', sessionId ? { sessionId } : {});
  }
  session(id) { const s = this.sessions.get(id); if (!s || s.closed) throw new GatewayError('SESSION_NOT_FOUND', 404); return s; }
  owner(ctx, s) {
    if (ctx.credentialId !== s.credentialId || ctx.subject !== s.subject || ctx.version !== s.version) throw new GatewayError('SESSION_OWNER_MISMATCH', 403);
  }
  async connect(token, deviceId, { signal } = {}) {
    return this.serialize(() => this.run(token, deviceId, 'session.open', async ctx => {
      if (!validId(deviceId)) throw new GatewayError('INVALID_ARGUMENTS', 400);
      await this.guardEntitlement(ctx, 'session.open');
      const s = { ...ctx, id: randomUUID(), handle: null, createdAt: this.now(), lastUsed: this.now(), connectedAt: 0, closed: false };
      this.sessions.set(s.id, s);
      try {
        await this.ensureConnection(token, s, signal);
        this.log(ctx, 'session.open', 'READY', { sessionId: s.id });
      } catch (e) { await this.adapter.disconnect(s.handle); this.sessions.delete(s.id); throw e; }
      return this.view(s);
    }));
  }
  view(s) {
    const connected = this.adapter.isConnected(s.handle) && this.now() - s.lastUsed < this.idleMs && this.now() - s.connectedAt < this.maxSessionMs;
    return { sessionId: s.id, deviceId: s.deviceId, subject: s.subject, state: connected ? 'READY' : 'RECONNECTING', confirmationRequired: false,
      synthetic: true, lifecycle: { L1: connected ? 'ONLINE' : 'UNKNOWN', L2: 'VALIDATED', L3: this.now() - s.lastUsed < this.standbyMs ? 'QUICK_STANDBY' : 'EXPIRED', L4: connected ? 'CONNECTED' : 'ABSENT' } };
  }
  async ensureConnection(token, s, signal) {
    this.owner(this.registry.validate(token, s.deviceId), s);
    if (s.handle && (!this.adapter.isConnected(s.handle) || this.now() - s.lastUsed >= this.idleMs || this.now() - s.connectedAt >= this.maxSessionMs)) {
      await this.adapter.disconnect(s.handle); s.handle = null;
    }
    if (s.handle) return;
    const deadline = Date.now() + this.reconnectMs;
    let backoff = 5;
    for (;;) {
      if (signal?.aborted) throw new GatewayError('CANCELLED', 409);
      this.owner(this.registry.validate(token, s.deviceId), s);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new GatewayError('RECONNECT_DEADLINE', 503);
      const controller = new AbortController();
      const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
      let timer;
      try {
        const pending = this.adapter.connect(s.deviceId, { signal: controller.signal });
        pending.then(h => { if (controller.signal.aborted) this.adapter.disconnect(h).catch(() => {}); }, () => {});
        const h = await Promise.race([pending, new Promise((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new GatewayError('RECONNECT_DEADLINE', 503)); }, remaining);
          controller.signal.addEventListener('abort', () => reject(new GatewayError(signal?.aborted ? 'CANCELLED' : 'RECONNECT_DEADLINE', 503)), { once: true });
        })]);
        try { this.owner(this.registry.validate(token, s.deviceId), s); } catch (e) { await this.adapter.disconnect(h); throw e; }
        s.handle = h; s.connectedAt = this.now(); return;
      } catch (e) {
        if (e.code !== 'DEVICE_OFFLINE') throw e;
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
      await sleep(Math.min(backoff, Math.max(1, deadline - Date.now())), undefined, { signal }).catch(() => { throw new GatewayError('CANCELLED', 409); });
      backoff = Math.min(backoff * 2, 40);
    }
  }
  async status(token, sessionId) {
    return this.serialize(async () => { const s = this.session(sessionId); return this.run(token, s.deviceId, 'session.status', async ctx => {
      this.owner(ctx, s); return this.view(s);
    }, { sessionId }); });
  }
  async reconnect(token, sessionId, { signal } = {}) {
    return this.serialize(async () => { const s = this.session(sessionId); return this.run(token, s.deviceId, 'session.reconnect', async ctx => {
      this.owner(ctx, s); if (s.handle) await this.adapter.disconnect(s.handle); s.handle = null;
      await this.ensureConnection(token, s, signal); s.lastUsed = this.now();
      this.log(ctx, 'session.reconnect', 'READY', { sessionId }); return this.view(s);
    }, { sessionId }); });
  }
  async close(token, sessionId) {
    return this.serialize(async () => { const s = this.session(sessionId); return this.run(token, s.deviceId, 'session.close', async ctx => {
      this.owner(ctx, s); await this.adapter.disconnect(s.handle); s.handle = null; s.closed = true;
      this.log(ctx, 'session.close', 'CLOSED', { sessionId }); return { state: 'CLOSED' };
    }, { sessionId }); });
  }
  validateAction(action, args) {
    // 补改线3：新增 drag / clipboard_set / clipboard_get（剪贴板双向+
    // 原生拖拽进 API 面；音频采集播放 NOT_RUN 不进动作面，防假报）。
    if (!['click', 'input', 'elevate', 'reboot', 'drag', 'clipboard_set', 'clipboard_get'].includes(action)) throw new GatewayError('ACTION_NOT_SUPPORTED', 400);
    const coord = (v) => Number.isInteger(v) && v >= 0 && v <= 100000;
    if (action === 'click') { shape(args, ['x', 'y']); if (!coord(args.x) || !coord(args.y)) throw new GatewayError('INVALID_ARGUMENTS', 400); }
    else if (action === 'input') { shape(args, ['text']); if (typeof args.text !== 'string' || args.text.length > 4096) throw new GatewayError('INVALID_ARGUMENTS', 400); }
    else if (action === 'drag') {
      shape(args, ['fromX', 'fromY', 'toX', 'toY'], ['button', 'steps']);
      if (![args.fromX, args.fromY, args.toX, args.toY].every(coord)) throw new GatewayError('INVALID_ARGUMENTS', 400);
      if (args.button !== undefined && !['left', 'right'].includes(args.button)) throw new GatewayError('INVALID_ARGUMENTS', 400);
      if (args.steps !== undefined && (!Number.isInteger(args.steps) || args.steps < 2 || args.steps > 64)) throw new GatewayError('INVALID_ARGUMENTS', 400);
    }
    else if (action === 'clipboard_set') {
      shape(args, ['text']);
      if (typeof args.text !== 'string' || args.text.includes('\0') || Buffer.byteLength(args.text, 'utf8') > 262144) throw new GatewayError('INVALID_ARGUMENTS', 400);
    }
    else shape(args, []);
  }
  async action(token, sessionId, requestId, action, args, { signal } = {}) {
    return this.serialize(async () => { const s = this.session(sessionId); return this.run(token, s.deviceId, `control.${action}`, async ctx => {
      this.owner(ctx, s); if (!validId(requestId)) throw new GatewayError('REQUEST_ID_REQUIRED', 400);
      this.validateAction(action, args);
      await this.guardEntitlement(ctx, `control.${action}`, sessionId);
      const fingerprint = digest(JSON.stringify({ action, args }));
      const old = this.journal.find(ctx, requestId, fingerprint);
      if (old) { this.log(ctx, `control.${action}`, 'DUPLICATE_NOT_REPLAYED', { sessionId, requestId }); return { ...old, duplicate: true, replayed: false }; }
      await this.ensureConnection(token, s, signal);
      const pending = { state: 'UNKNOWN_OUTCOME', code: 'DISPATCH_INTENT_RECORDED', replayed: false };
      this.journal.put(ctx, requestId, fingerprint, 'DISPATCHING', pending);
      this.log(ctx, `control.${action}`, 'DISPATCHING', { sessionId, requestId, details: { argumentSha256: fingerprint } });
      // The last authorization read precedes dispatch. No modal/confirmation or auth-body fallback exists.
      this.owner(this.registry.validate(token, s.deviceId), s);
      if (signal?.aborted) throw new GatewayError('CANCELLED', 409);
      let reply, timer;
      const controller = new AbortController(), abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      try {
        reply = await Promise.race([
          this.adapter.execute(s.handle, action, { ...args, requestId }, { signal: controller.signal }),
          new Promise((_, reject) => {
            timer = setTimeout(() => { controller.abort(); reject(new Error('COMMAND_DEADLINE')); }, this.commandMs);
            controller.signal.addEventListener('abort', () => reject(new Error('COMMAND_ABORTED')), { once: true });
          })
        ]);
        if (!reply || reply.state !== 'EFFECT_VERIFIED') reply = { state: 'UNKNOWN_OUTCOME', code: 'UNVERIFIED_ADAPTER_RESULT', replayed: false };
      } catch {
        reply = { state: 'UNKNOWN_OUTCOME', code: 'DISPATCH_OUTCOME_UNCERTAIN', replayed: false };
        await this.adapter.disconnect(s.handle); s.handle = null;
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
      this.journal.put(ctx, requestId, fingerprint, 'FINISHED', reply);
      this.log(ctx, `control.${action}`, reply.state, { sessionId, requestId }); s.lastUsed = this.now();
      if (action === 'reboot' && reply.state === 'EFFECT_VERIFIED') {
        s.handle = null;
        try { await this.ensureConnection(token, s, signal); reply = { ...reply, reconnect: 'READY' }; }
        catch (e) { reply = { ...reply, reconnect: e.code || 'RECONNECT_FAILED' }; }
        this.log(ctx, 'reboot.reconnect', reply.reconnect, { sessionId, requestId });
        this.journal.put(ctx, requestId, fingerprint, 'FINISHED', reply);
      }
      return { ...reply, confirmationRequired: false };
    }, { sessionId, requestId }); });
  }
  async shutdown() { await this.tail; for (const s of this.sessions.values()) { await this.adapter.disconnect(s.handle); s.handle = null; s.closed = true; } }
}
