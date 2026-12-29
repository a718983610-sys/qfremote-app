'use strict';
// Preloaded only by test-social-http.cjs into an isolated child. Exercise
// the real receiver with test authority callbacks, never a production pin.
const gate = require('../../server/ext/account-delete-gate.cjs');
const receive = gate.receive;
gate.receive = (req, opts) => receive(req, {
  ...opts,
  approved: () => true,
  verifyOperation: () => ({ ok: true, fenced: true, username: 'alice', subject: 'test-user',
    operationId: 'test-job', idempotencyKey: 'test-job/delete-social' }),
});
