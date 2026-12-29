'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Execute the actual factory with a recorder instead of a live MC command.
test('deleting an account never enqueues a ban, even when called directly', async () => {
  const source = fs.readFileSync(require.resolve('./server.js'), 'utf8');
  const factory = source.match(/function accountDeletionSteps\(\) \{[\s\S]*?\n\}/)[0];
  const commands = [];
  const steps = vm.runInNewContext('(' + factory + ')()', {
    enqueueOp: op => op(),
    runMcdbOp: async (...args) => { commands.push(args); return { ok: true }; },
    require,
  });
  const remove = steps['delete-account'];
  const result = await remove('alice@example.test');
  assert.deepEqual(commands, []);
  assert.equal(remove.available(), false);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'BAN_REFUSED');
});

test('the checklist never describes a ban as deletion', () => {
  const { DELETION_CHECKLIST } = require('./account-selfservice-core');
  const terminal = DELETION_CHECKLIST.filter(s => s.kind === 'purge').at(-1);
  assert.equal(terminal.id, 'delete-account');
  assert.doesNotMatch(terminal.label, /mcdb ban/i);
});
