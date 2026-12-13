'use strict';
// Local DOM only; no server, Electron, real clipboard or navigation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '..', 'offline.html'), 'utf8');

(async () => {
  const dom = new JSDOM(html, {
    url: 'https://fixture.invalid/offline.html?d=600',
    runScripts: 'outside-only'
  });
  try {
    const w = dom.window, d = w.document;
    const timers = new Map();
    let next = 0;
    w.setTimeout = (fn, ms) => { const id = ++next; timers.set(id, {fn, ms}); return id; };
    w.clearTimeout = id => timers.delete(id);
    const calls = [];
    Object.defineProperty(w.navigator, 'clipboard', {value: {
      writeText: text => new Promise((resolve, reject) => calls.push({text, resolve, reject}))
    }});
    for (const script of d.querySelectorAll('script')) w.eval(script.textContent);
    const button = d.getElementById('copyBtn');
    const status = d.getElementById('copyStatus');
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const feedbackTimers = () => [...timers.entries()].filter(([, t]) => t.ms === 2000);
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(button.textContent, '复制日志');
    button.click();
    assert.equal(button.disabled, true);
    assert.equal(status.textContent, '正在复制…');
    button.click();
    assert.equal(calls.length, 1);
    calls[0].resolve();
    await settle();
    assert.equal(button.disabled, false);
    assert.equal(status.textContent, '已复制日志');
    const [[oldId]] = feedbackTimers();
    button.click();
    assert.equal(timers.has(oldId), false, 'old feedback timer cancelled');
    calls[1].reject(new Error('fixture'));
    await settle();
    assert.equal(status.textContent, '复制失败，请重试。');
    assert.equal(button.disabled, false);
    button.click();
    calls[2].resolve();
    await settle();
    assert.equal(status.textContent, '已复制日志');
    assert.equal(feedbackTimers().length, 1);
    const [[id, timer]] = feedbackTimers();
    timers.delete(id);
    timer.fn();
    assert.equal(status.textContent, '');
    assert.equal(button.textContent, '复制日志');
    console.log('offline-copy-feedback PASS (local DOM only)');
  } finally {
    dom.window.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
