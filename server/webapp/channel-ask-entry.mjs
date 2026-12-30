/*
 * 连接时通道询问：浏览器接线（2026-12-30 夜 C 线候选）。
 * 与 theme-icon-entry 同源取权益：首屏 window.__QF_BOOT__.entitlement，
 * 之后 app checkSessionInner 每次 /license/api/me 后派发
 * CustomEvent('qf:entitlement', {detail}) 实时更新。权益缺失/过期/普通
 * 一律由 channel-ask.mjs 决策为快照直连，本文件不设任何判定门。
 *
 * 对外：window.QFChannelAsk = {
 *   connect(deviceName, connectFn)  用户点连接时调用；connectFn(channel) 至多一次，
 *                                   channel 为 'video' | 'snapshot'，用户取消则不调用。
 *   changePreference()              改记住的通道（Pro 才弹询问），返回 Promise<结果>。
 *   getEntitlement() / decide()     只读诊断（不含密钥与账号标识）。
 * }
 * 样式只用 qf-tokens 变量（黑白灰 + Pro 金 --web-pro-label-*），无色值字面量、无蓝色。
 */
import { connectWithChannelAsk, changeChannelPreference, resolveChannelDecision, readChannelPref } from './channel-ask.mjs';

const STYLE = `
.qf-cha-scrim{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--overlay-scrim)}
.qf-cha-card{width:min(420px,100%);background:var(--card);color:var(--tx);border:1px solid var(--line);border-radius:var(--radius-modal);box-shadow:var(--card-shadow);padding:20px;font-family:var(--font-sans)}
.qf-cha-title{margin:0 0 4px;font-size:var(--fs-18);line-height:var(--lh-title)}
.qf-cha-title .qf-cha-pro{color:var(--web-pro-label-ink);font-weight:700}
.qf-cha-sub{margin:0 0 16px;color:var(--sub);font-size:var(--fs-13);line-height:var(--lh-body)}
.qf-cha-opts{display:grid;gap:10px;margin:0 0 14px;padding:0;border:0}
.qf-cha-opt{display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid var(--line);border-radius:var(--r);background:var(--tint);cursor:pointer}
.qf-cha-opt:hover{background:var(--hover)}
.qf-cha-opt:has(input:checked){border-color:var(--web-pro-label-ink);box-shadow:inset 0 0 0 1px var(--web-pro-label-ink)}
.qf-cha-opt:has(input:focus-visible){outline:2px solid var(--tx);outline-offset:2px}
.qf-cha-opt input{margin-top:3px;accent-color:var(--tx)}
.qf-cha-opt b{display:block;font-size:var(--fs-15)}
.qf-cha-opt b .qf-cha-pro{color:var(--web-pro-label-ink)}
.qf-cha-opt span{display:block;color:var(--sub);font-size:var(--fs-13);line-height:var(--lh-body)}
.qf-cha-remember{display:flex;gap:8px;align-items:center;color:var(--sub);font-size:var(--fs-13);margin:0 0 18px;cursor:pointer}
.qf-cha-remember input{accent-color:var(--tx)}
.qf-cha-acts{display:flex;gap:10px;justify-content:flex-end}
.qf-cha-btn{appearance:none;border:1px solid var(--line);border-radius:var(--r);background:var(--card);color:var(--tx);padding:10px 18px;font-size:var(--fs-14);cursor:pointer}
.qf-cha-btn:hover{background:var(--hover)}
.qf-cha-btn--primary{background:var(--tx);color:var(--bg);border-color:var(--tx);font-weight:600}
.qf-cha-btn--primary:hover{background:var(--tx);opacity:.88}
.qf-cha-btn:focus-visible{outline:2px solid var(--web-pro-label-ink);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.qf-cha-card{transition:none}}
`;

function ensureStyle(doc) {
  if (!doc || typeof doc.createElement !== 'function' || doc.getElementById('qfChannelAskStyle')) return;
  const style = doc.createElement('style');
  style.id = 'qfChannelAskStyle';
  style.textContent = STYLE;
  (doc.head || doc.documentElement).appendChild(style);
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/*
 * 询问弹窗：返回 Promise<{channel, remember} | null>（null = 用户取消）。
 * 设备名只经 textContent 写入，不拼 HTML。Esc / 点遮罩 = 取消；
 * 焦点落在预选选项，关闭后还给触发元素。
 */
export function askChannelDialog(doc, { preselect = 'video', pref = null, deviceName = '' } = {}) {
  ensureStyle(doc);
  return new Promise((resolve) => {
    const trigger = doc.activeElement || null;
    const scrim = el(doc, 'div', 'qf-cha-scrim');
    const card = el(doc, 'div', 'qf-cha-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'qfChaTitle');

    const title = el(doc, 'h2', 'qf-cha-title');
    title.id = 'qfChaTitle';
    title.append(doc.createTextNode('选择连接通道 '));
    const proTag = el(doc, 'span', 'qf-cha-pro', 'Pro');
    title.append(proTag);
    const sub = el(doc, 'p', 'qf-cha-sub',
      deviceName ? `连接「${deviceName}」前选一种画面通道，之后可在会话里改。` : '连接前选一种画面通道，之后可在会话里改。');

    const opts = el(doc, 'fieldset', 'qf-cha-opts');
    const legend = el(doc, 'legend', '', '画面通道');
    legend.style.position = 'absolute';
    legend.style.left = '-9999px';
    opts.append(legend);
    const radios = {};
    const defs = [
      ['video', '视频流', 'Pro 低延迟连续画面，操作跟手；流量占用较高。', true],
      ['snapshot', '快照流', '定时画面刷新，省流量；操作回显稍慢。', false],
    ];
    for (const [value, name, desc, isPro] of defs) {
      const label = el(doc, 'label', 'qf-cha-opt');
      const input = el(doc, 'input');
      input.type = 'radio';
      input.name = 'qf-cha-channel';
      input.value = value;
      input.checked = preselect === value;
      radios[value] = input;
      const text = el(doc, 'span');
      const head = el(doc, 'b');
      head.append(doc.createTextNode(name));
      if (isPro) head.append(doc.createTextNode(' · '), el(doc, 'span', 'qf-cha-pro', 'Pro'));
      text.append(head, el(doc, 'span', '', desc));
      label.append(input, text);
      opts.append(label);
    }

    const rememberLabel = el(doc, 'label', 'qf-cha-remember');
    const remember = el(doc, 'input');
    remember.type = 'checkbox';
    remember.checked = !!(pref && pref.remember);
    rememberLabel.append(remember, doc.createTextNode('记住选择，下次直接用此通道连接（可随时改）'));

    const acts = el(doc, 'div', 'qf-cha-acts');
    const cancel = el(doc, 'button', 'qf-cha-btn', '取消');
    cancel.type = 'button';
    const confirm = el(doc, 'button', 'qf-cha-btn qf-cha-btn--primary', '连接');
    confirm.type = 'button';
    acts.append(cancel, confirm);

    card.append(title, sub, opts, rememberLabel, acts);
    scrim.append(card);
    doc.body.append(scrim);

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      scrim.remove();
      if (trigger && typeof trigger.focus === 'function' && trigger.isConnected !== false) {
        try { trigger.focus(); } catch { /* 焦点归还失败不影响连接 */ }
      }
      resolve(value);
    };
    cancel.addEventListener('click', () => finish(null));
    confirm.addEventListener('click', () => {
      const chosen = radios.video.checked ? 'video' : 'snapshot';
      finish({ channel: chosen, remember: remember.checked === true });
    });
    scrim.addEventListener('click', (ev) => { if (ev.target === scrim) finish(null); });
    scrim.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); finish(null); return; }
      if (ev.key === 'Enter' && ev.target && ev.target.type === 'radio') {
        ev.preventDefault();
        confirm.click();
        return;
      }
      if (ev.key !== 'Tab') return;
      const focusables = [radios.video, radios.snapshot, remember, cancel, confirm];
      const idx = focusables.indexOf(doc.activeElement);
      if (idx === -1) return;
      ev.preventDefault();
      const next = focusables[(idx + (ev.shiftKey ? focusables.length - 1 : 1)) % focusables.length];
      next.focus();
    });
    (radios[preselect] || radios.video).focus();
  });
}

export function entitlementFromBoot(boot) {
  const e = boot && typeof boot === 'object' ? boot.entitlement : null;
  return e && typeof e === 'object' ? e : null;
}

export function initChannelAsk(win = globalThis) {
  const doc = win.document;
  let current = entitlementFromBoot(win.__QF_BOOT__);
  if (typeof win.addEventListener === 'function') {
    win.addEventListener('qf:entitlement', (ev) => {
      current = ev && ev.detail && typeof ev.detail === 'object' ? ev.detail : null;
    });
  }
  const storage = (() => { try { return win.localStorage || null; } catch { return null; } })();
  const ask = (args) => askChannelDialog(doc, args);
  const api = {
    connect(deviceName, connectFn) {
      return connectWithChannelAsk({
        entitlement: current, storage, ask, deviceName: deviceName || '',
        connect: (channel) => connectFn(channel),
      });
    },
    changePreference() {
      return changeChannelPreference({ entitlement: current, storage, ask });
    },
    getEntitlement() { return current; },
    decide() { return resolveChannelDecision({ entitlement: current, pref: readChannelPref(storage) }); },
  };
  win.QFChannelAsk = api;
  return api;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') initChannelAsk(window);
