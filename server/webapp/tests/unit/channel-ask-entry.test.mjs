// channel-ask-entry 单测：权益来源（boot + qf:entitlement 事件）与询问弹窗行为。
// 无 jsdom 依赖：最小 fake DOM 只覆盖弹窗实际用到的 API。
import test from 'node:test';
import assert from 'node:assert/strict';
import { askChannelDialog, initChannelAsk, entitlementFromBoot } from '../../channel-ask-entry.mjs';

class FakeEl {
  constructor(tag, doc) {
    this.tagName = tag; this.ownerDocument = doc; this.children = [];
    this.className = ''; this.style = {}; this.attrs = {}; this.listeners = {};
    this.checked = false; this.type = ''; this.value = ''; this.name = '';
    this.isConnected = true; this.removed = false; this._text = '';
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent || '').join(''); }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  appendChild(n) { this.append(n); return n; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, ev = {}) {
    ev.target = ev.target || this;
    ev.preventDefault = ev.preventDefault || (() => {});
    for (const fn of this.listeners[type] || []) fn(ev);
  }
  click() { this.dispatch('click', { target: this }); }
  focus() { this.ownerDocument.activeElement = this; }
  remove() { this.removed = true; this.isConnected = false; }
  findAll(pred, out = []) {
    for (const c of this.children) { if (pred(c)) out.push(c); if (c.findAll) c.findAll(pred, out); }
    return out;
  }
}
function fakeDoc() {
  const doc = {
    activeElement: null,
    createElement: (tag) => new FakeEl(tag, doc),
    createTextNode: (text) => { const n = new FakeEl('#text', doc); n._text = String(text); return n; },
    getElementById: () => null,
  };
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  doc.documentElement = new FakeEl('html', doc);
  return doc;
}
function dialogParts(doc) {
  const scrim = doc.body.children[doc.body.children.length - 1];
  const radios = scrim.findAll((n) => n.tagName === 'input' && n.type === 'radio');
  const remember = scrim.findAll((n) => n.tagName === 'input' && n.type === 'checkbox')[0];
  const buttons = scrim.findAll((n) => n.tagName === 'button');
  return { scrim, radios, remember, cancel: buttons[0], confirm: buttons[1] };
}

test('entitlementFromBoot: 只认对象形状', () => {
  assert.equal(entitlementFromBoot(null), null);
  assert.equal(entitlementFromBoot({}), null);
  assert.deepEqual(entitlementFromBoot({ entitlement: { proActive: true } }), { proActive: true });
});

test('弹窗: Pro 预选视频流，改选快照+记住后确认返回选择', async () => {
  const doc = fakeDoc();
  const pending = askChannelDialog(doc, { preselect: 'video', pref: null, deviceName: '书房电脑' });
  const { scrim, radios, remember, confirm } = dialogParts(doc);
  assert.equal(scrim.attrs.role, undefined); // role 在 card 上
  const card = scrim.children[0];
  assert.equal(card.attrs.role, 'dialog');
  assert.equal(card.attrs['aria-modal'], 'true');
  assert.ok(card.textContent.includes('书房电脑'));
  assert.ok(card.textContent.includes('视频流'));
  assert.ok(card.textContent.includes('快照流'));
  assert.equal(radios[0].value, 'video');
  assert.equal(radios[0].checked, true);
  assert.equal(doc.activeElement, radios[0]);
  radios[0].checked = false; radios[1].checked = true; remember.checked = true;
  confirm.click();
  assert.deepEqual(await pending, { channel: 'snapshot', remember: true });
  assert.equal(scrim.removed, true);
});

test('弹窗: 取消按钮与 Esc 都返回 null（不连接）', async () => {
  const doc1 = fakeDoc();
  const p1 = askChannelDialog(doc1, { preselect: 'snapshot', pref: { channel: 'snapshot', remember: true } });
  const parts1 = dialogParts(doc1);
  assert.equal(parts1.radios[1].checked, true);
  assert.equal(parts1.remember.checked, true);
  parts1.cancel.click();
  assert.equal(await p1, null);

  const doc2 = fakeDoc();
  const p2 = askChannelDialog(doc2, { preselect: 'video' });
  dialogParts(doc2).scrim.dispatch('keydown', { key: 'Escape' });
  assert.equal(await p2, null);
});

test('接线: boot 普通权益直连快照；qf:entitlement 更新为 Pro 后记住通道直连', async () => {
  const doc = fakeDoc();
  const listeners = {};
  const store = new Map([['qf-channel-pref-v1', '{"channel":"video","remember":true}']]);
  const win = {
    document: doc,
    __QF_BOOT__: { entitlement: { proActive: false, proUntil: null } },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  const api = initChannelAsk(win);
  assert.equal(win.QFChannelAsk, api);
  const got = [];
  const r1 = await api.connect('电脑A', (ch) => got.push(ch));
  assert.deepEqual(got, ['snapshot']); // 普通：记住的视频偏好被忽略
  assert.equal(r1.reason, 'normal');
  assert.equal(doc.body.children.length, 0); // 没弹询问

  listeners['qf:entitlement']({ detail: { proActive: true, proUntil: Date.now() + 86_400_000 } });
  const r2 = await api.connect('电脑A', (ch) => got.push(ch));
  assert.deepEqual(got, ['snapshot', 'video']); // Pro + 已记住：直连视频流不弹
  assert.equal(r2.reason, 'pro-remembered');
  assert.equal(doc.body.children.length, 0);
  assert.equal(api.decide().entitlementClass, 'pro');
});
