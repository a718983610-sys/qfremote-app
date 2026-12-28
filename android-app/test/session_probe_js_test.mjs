// 用合成页面、虚拟单调时钟及手工 rAF 回调执行 Dart 内的原脚本，无网络。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../lib/core/session_stage.dart', import.meta.url), 'utf8');
const probe = new vm.Script(source.split("const String kSessionStateJs = r'''")[1].split("'''")[0]);
function fixture() {
  let clock = 0;
  let callbacks = [];
  const page = {
    window: { Sess: { state: 'waiting' } },
    document: { hidden: false, querySelector: () => null },
    performance: { now: () => clock },
    requestAnimationFrame: cb => callbacks.push(cb),
  };
  const sandbox = vm.createContext(page);
  function step(ms, n) {
    for (let i = 0; i < n; i++) {
      clock += ms / n;
      const batch = callbacks;
      callbacks = [];
      batch.forEach(cb => cb());
    }
    return JSON.parse(probe.runInContext(sandbox));
  }
  return { page, step, pending: () => callbacks.length };
}

test('one callback loop; baseline has no estimate, 1 s / 2 s / irregular use actual time', () => {
  const { step, pending } = fixture();
  assert.equal(step(0, 0).rafCount, undefined);
  for (const [ms,n] of [[1000,60], [2000,120], [1350,81]]) {
    const v = step(ms, n);
    assert.equal(v.rafCount, n);
    assert.ok(Math.abs(v.sampleMs - ms) < 0.001);
    assert.equal(pending(), 1);
    assert.equal(v.sessState, 'waiting');
  }
});
test('stale or hidden intervals do not create a fabricated rate', () => {
  const { page, step, pending } = fixture();
  step(0, 0);
  assert.equal(step(6001, 1).rafCount, undefined);
  page.document.hidden = true;
  assert.equal(step(1000, 1).rafCount, undefined);
  page.document.hidden = false;
  assert.equal(step(1000, 1).rafCount, undefined);
  assert.equal(step(1000, 60).rafCount, 60);
  assert.equal(pending(), 1);
});
test('without rAF, page status is still read; no FPS is supplied', () => {
  const {page,step} = fixture();
  delete page.requestAnimationFrame;
  const v = step(0,0);
  assert.equal(v.rafCount, undefined);
  assert.equal(v.sessState, 'waiting');
  assert.equal(step(1000, 1).rafCount, undefined);
});
