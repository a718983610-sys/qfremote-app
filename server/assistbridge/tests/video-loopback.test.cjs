'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runLoopback } = require('../../../tools/qfr-cohort/video-loopback.cjs');

test('local loopback proves the isolated wiring end to end, and says it is not field evidence', async () => {
    const report = await runLoopback({ width: 64, height: 48, actions: 4 });
    assert.equal(report.label, 'LOCAL_LOOPBACK_NOT_FIELD_EVIDENCE');
    assert.equal(report.real_device, false);
    assert.equal(report.opened.ok, true);
    assert.equal(report.opened.mode, 'stream');
    assert.equal(report.firstFrame.codec, 'jpeg');
    assert.equal(report.batch.outcome, 'confirmed');
    assert.equal(report.batch.confirmed, true);
    assert.deepEqual(report.batch.statuses, ['EXECUTED', 'EXECUTED', 'EXECUTED', 'EXECUTED']);
    assert.equal(report.receipts.executed, 4);
    assert.equal(report.receipts.received >= 4, true);
    assert.equal(report.disconnect.physical_release_verified, false);
    assert.equal(report.disconnect.releaseCommands >= 1, true);
    assert.equal(JSON.stringify(report).includes('loopback-token'), false);
});
