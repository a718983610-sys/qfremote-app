'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { createAppealStore } = require('./appeal-store.cjs');
function createPasswordResetFlow(ports) {
  const store = createAppealStore(ports.file);
  const now = () => (ports.now || Date.now)();
  const fail = (code, pending = false) => ({ ok: false, code, pending });
  function checksum(row) {
    const { checksum: ignored, ...reset } = row.reset;
    return createHash('sha256').update(JSON.stringify([
      row.id, row.key, row.username, row.status, row.token || null, reset,
    ])).digest('hex');
  }
  function checked(row) {
    if (row.reset) row.reset = { ...row.reset, checksum: checksum(row) };
    return row;
  }
  function matching(data, token) {
    const rows = data.appeals.filter(r => r.token === token);
    return rows.length === 1 ? rows[0] : null;
  }
  function credentialReady(data, token, id) {
    const claim = ports.select(data, token), at = now();
    return claim?.id === id && claim.tokenPurpose === 'password-reset' &&
      Number.isSafeInteger(claim.tokenIssuedAt) && claim.tokenIssuedAt > 0 && claim.tokenIssuedAt <= at &&
      Number.isSafeInteger(claim.tokenExpiresAt) && claim.tokenExpiresAt > at &&
      claim.tokenExpiresAt > claim.tokenIssuedAt;
  }
  return {
    async run(input) {
      if (typeof input?.token !== 'string' || !/^[a-f0-9]{48}$/.test(input.token)) return fail('RESET_TOKEN_INVALID');
      let candidate;
      try { candidate = matching(store.read(), input.token); } catch { return fail('RESET_STORAGE_UNAVAILABLE'); }
      if (!candidate || typeof candidate.username !== 'string' ||
          candidate.key !== candidate.username.trim().toLowerCase()) return fail('RESET_TOKEN_INVALID');
      return store.withToken('account/' + candidate.key, async () => {
        let row, stage = 'initial';
        try {
          const data = store.read();
          row = matching(data, input.token);
          if (!row || typeof row.username !== 'string' || !row.username.trim() ||
              row.key !== row.username.trim().toLowerCase()) return fail('RESET_TOKEN_INVALID');
          if (row.reset && (row.status !== 'resetting' || typeof row.reset !== 'object' ||
              Array.isArray(row.reset) || row.reset.checksum !== checksum(row))) return fail('RESET_RESULT_UNCONFIRMED', true);
          function update(fields) {
            const next = checked({ ...row, ...fields });
            row = store.change(row, next);
          }
          if (row.status === 'resetting') {
            stage = row.reset?.phase;
            if (stage === 'executing') {
              let proof;
              try { proof = await ports.reconcilePassword?.(row.username,
                { operationId: row.reset.operationId, token: input.token }); } catch { /* no trusted evidence */ }
              if (proof?.ok !== true || proof.applied !== true || proof.operationId !== row.reset.operationId ||
                  proof.username !== row.key) return fail('RESET_RESULT_UNCONFIRMED', true);
              update({ reset: { ...row.reset, phase: 'applied', appliedAt: now() } });
              stage = 'applied';
            }
            if (!['prepared', 'applied'].includes(stage) || !row.reset.operationId) return fail('RESET_RESULT_UNCONFIRMED', true);
            if (stage === 'prepared') {
              const next = { ...row, status: 'approved' }; delete next.reset;
              row = store.change(row, next);
            }
          }
          if (stage !== 'applied') {
            if (!credentialReady(store.read(), input.token, row.id)) return fail('RESET_TOKEN_INVALID');
            if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 256 ||
                input.password !== input.password2) return fail('RESET_PASSWORD_INVALID');
            const operationId = randomUUID();
            update({ status: 'resetting', reset: { operationId, phase: 'prepared', startedAt: now() } });
            stage = 'prepared';
            let credentials;
            try { credentials = await ports.hashPassword(input.password); }
            catch {
              const next = { ...row, status: 'approved' }; delete next.reset;
              row = store.change(row, next);
              return fail('RESET_HASH_UNAVAILABLE');
            }
            if (typeof credentials?.salt !== 'string' || !credentials.salt ||
                typeof credentials.hash !== 'string' || !credentials.hash) return fail('RESET_HASH_UNAVAILABLE');
            // Recheck the credential after an asynchronous hash, including the
            // exact expiry boundary. No request field can attest this phase.
            const checked = store.read();
            const approved = { ...row, status: 'approved' };
            const checkData = { ...checked, appeals: checked.appeals.map(r => r.id === row.id ? approved : r) };
            if (!credentialReady(checkData, input.token, row.id)) {
              const next = { ...row, status: 'approved' }; delete next.reset;
              row = store.change(row, next);
              return fail('RESET_TOKEN_INVALID');
            }
            update({ reset: { ...row.reset, phase: 'executing' } });
            stage = 'executing';
            let result;
            try { result = await ports.applyPassword({ username: row.username, token: input.token,
              operationId, ...credentials }); } catch { /* an unknown root outcome is not retried */ }
            if (result?.ok !== true) {
              if (result?.noEffect === true) {
                const next = { ...row, status: 'approved' }; delete next.reset;
                row = store.change(row, next);
                return fail('RESET_NOT_APPLIED');
              }
              return fail('RESET_RESULT_UNCONFIRMED', true);
            }
            update({ reset: { ...row.reset, phase: 'applied', appliedAt: now() } });
            stage = 'applied';
          }
          let receipt;
          try { receipt = await ports.revokeSessions(row.username); } catch { /* retry cleanup only */ }
          if (receipt?.ok !== true || receipt.allRevoked !== true || receipt.error) return fail('RESET_SESSIONS_PENDING', true);
          let freeze;
          try { freeze = await ports.clearFreeze(row.key, { token: input.token }); } catch { /* retry cleanup only */ }
          if (freeze?.ok !== true || freeze.error) return fail('RESET_FREEZE_PENDING', true);
          const done = { ...row, status: 'done', doneAt: now(), reset: { ...row.reset, phase: 'complete' } };
          delete done.token;
          row = store.change(row, checked(done));
          return { ok: true, sessionsRevoked: true };
        } catch { return fail(stage === 'executing' ? 'RESET_RESULT_UNCONFIRMED' : 'RESET_STORAGE_UNAVAILABLE', true); }
      });
    },
  };
}
module.exports = { createPasswordResetFlow };
