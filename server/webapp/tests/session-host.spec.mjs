// QFRemote 3.0 session UI. No credentials or remote engine: use the actual view
// entry with no device parameter, then mount a body-level, inert srcdoc sample.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const site = new URL('../index.html', import.meta.url).href;
const fs = '[data-act="fullscreen"]', exit = '[data-act="exit-fullscreen"]';
const settings = '[data-act="settings"]', cap = '[data-cap="mute"]';
const status = '#qfCap-mute', sheet = '#qfScrimSettings';
async function setup(page, url = site) {
  if (url === site) await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
  await page.goto(url);
  await page.waitForSelector('.authwrap');
  await page.evaluate(async () => {
    document.getElementById('authRoot').hidden = true;
    document.getElementById('shellRoot').hidden = false;
    document.getElementById('bootFail').style.display = 'none';
    const view = document.getElementById('view');
    view.classList.add('view-session');
    await Views.session(view, '');
    if (Sess.maskCode !== 'NOT_FOUND') throw Error('fixture must not resolve any device');
    history.replaceState(null, '', '#session/local-view');
    document.getElementById('qfMask').hidden = true;
    document.getElementById('qfConnecting').hidden = true;
    const bd = document.createElement('div');
    bd.className = 'qf-session-backdrop'; bd.id = 'qfSessBackdrop';
    const f = document.createElement('iframe');
    f.id = 'qfFrame'; f.className = 'qf-session-frame';
    f.srcdoc = '<main>Local frame sample</main>';
    await new Promise(done => { f.onload = () => done(); document.body.append(bd, f); });
    window.localSample = { frame: f, doc: f.contentDocument, loads: 0 };
    f.onload = () => { window.localSample.loads++; };
    Sess.frame = f;
    syncSessionFrameGeometry();
  });
}
async function intact(page) {
  expect(await page.evaluate(() => {
    const f = window.localSample.frame;
    return f === Sess.frame && f.parentNode === document.body &&
      f.contentDocument === window.localSample.doc && window.localSample.loads === 0 &&
      document.elementFromPoint(innerWidth / 2, innerHeight / 2) === f;
  })).toBe(true);
}
test.beforeEach(async ({ page }) => setup(page));
for (const [width, height] of [[320,578],[390,844],[667,320],[768,810],[1440,900]]) {
  test.describe(width + 'x' + height, () => {
    test.use({ viewport: { width, height } });
    test('real Chromium fullscreen contains the same body-frame, then restores focus', async ({ page }) => {
      const toggle = page.locator(fs);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => document.fullscreenElement?.contains(Sess.frame))).toBe(true);
      await intact(page);
      const out = page.locator(width <= 600 ? exit : fs);
      await expect(out).toBeFocused();
      expect(await out.evaluate(el => el.offsetHeight)).toBeGreaterThanOrEqual(44);
      await out.click();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(toggle).toBeFocused();
      expect(await page.evaluate(() => document.fullscreenElement === null)).toBe(true);
      await intact(page);
    });
    test('tools fit; settings remain legible and release iframe focus on Escape', async ({ page }) => {
      const misses = await page.evaluate(() => [...document.querySelectorAll('.sv-tools button,.sv-bar button')].filter(el => {
        const r = el.getBoundingClientRect();
        return r.x < 0 || r.y < 0 || r.right > innerWidth || r.bottom > innerHeight || r.width < 44 || r.height < 44;
      }).map(el => el.dataset.act || el.dataset.morph));
      expect(misses).toEqual([]);
      await page.locator(settings).click();
      await expect(page.locator('#qfFrame')).toHaveAttribute('inert', '');
      await page.locator(cap).click();
      await expect(page.locator(status)).toHaveText('已记录偏好、能力未接入');
      await expect(page.locator(cap)).toHaveAttribute('aria-checked', 'true');
      expect(await page.locator(sheet).evaluate(el => [...el.querySelectorAll('.sv-sheet__b,.sv-opt__n,.sv-opt__d,.sv-opt__s')]
        .every(n => n.scrollWidth <= n.clientWidth + 1 && n.clientWidth > 0))).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.locator(sheet)).toBeHidden();
      await expect(page.locator('#qfFrame')).not.toHaveAttribute('inert', '');
      await expect(page.locator(settings)).toBeFocused();
      await intact(page);
    });
  });
}
for (const mode of ['reject', 'absent']) {
  test('native ' + mode + ' falls back to immersion; Back consumes sheet before immersion', async ({ page }) => {
    await page.evaluate(mode => {
      document.documentElement.requestFullscreen = mode === 'absent' ? undefined : () => Promise.reject(new Error('denied'));
    }, mode);
    await page.locator(fs).click();
    await expect(page.locator(fs)).toHaveAttribute('aria-label', /退出沉浸模式/);
    expect(await page.evaluate(() => Sess.fsImmersive && !Sess.fsNative)).toBe(true);
    await intact(page);
    await page.locator('[data-act="disconnect"]').click();
    await expect(page.locator('#qfCfCancel')).toBeFocused();
    await page.evaluate(() => sessionBackChain(document.getElementById('view')));
    await expect(page.locator('#qfScrimConfirm')).toBeHidden();
    await expect(page.locator(fs)).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(page.locator(fs)).toHaveAttribute('aria-pressed', 'false');
    await intact(page);
  });
}
test('native browser exit and unrelated fullscreen are not mistaken for session ownership', async ({ page }) => {
  await page.locator(fs).click();
  await expect(page.locator(fs)).toHaveAttribute('aria-pressed','true');
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.locator(fs)).toHaveAttribute('aria-pressed','false');
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await expect(page.locator(fs)).toHaveAttribute('aria-pressed','false');
  await page.evaluate(() => teardownSession());
  expect(await page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  await page.evaluate(() => document.exitFullscreen());
});
test('late denial after teardown does not enter immersion', async ({ page }) => {
  await page.evaluate(() => {
    document.documentElement.requestFullscreen = () => new Promise((_, reject) => { window.deny = reject; });
  });
  await page.locator(fs).click();
  await page.evaluate(() => { teardownSession(); window.deny(new Error('denied')); });
  expect(await page.evaluate(() => !Sess.active && !Sess.fsImmersive && !Sess.fsNative)).toBe(true);
  await expect(page.locator('#qfViewer')).toHaveAttribute('data-fs', 'false');
});
async function readyCapSession(page) {
  await page.evaluate(() => {
    Sess.state = 'connected';
    Sess.sm = QFSessionSM();
    for (let i=1;i<=2;i++) updateSessionReadiness(document.getElementById('view'), 'connected', true, i);
  });
}
test('settings receipt belongs to the exact bridge even when the same frame stays live', async ({page}) => {
  await readyCapSession(page);
  await page.evaluate(() => {
    Sess.frame.contentWindow.QFCap = () => new Promise(done => { window.confirmOld = done; });
  });
  await page.locator(settings).click();
  await page.locator(cap).click();
  await expect(page.locator(status)).toHaveText('等待确认');
  await page.evaluate(() => {
    window.newCalls = 0;
    Sess.frame.contentWindow.QFCap = () => { newCalls++; return true; };
    window.confirmOld(true);
  });
  await expect(page.locator(status)).toHaveText('状态未确认', {timeout:1500});
  await expect(page.locator(cap)).toHaveAttribute('aria-checked','false');
  expect(await page.evaluate(() => [newCalls, sessCaps().mute === undefined])).toEqual([0,true]);
  await page.locator(cap).click();
  await expect(page.locator(status)).toHaveText('已开启');
  expect(await page.evaluate(() => newCalls)).toBe(1);
});
test('settings receipts expire on a readiness gap; recovery never replays a preference', async ({page}) => {
  await readyCapSession(page);
  await page.evaluate(() => {
    window.muteCalls = [];
    Sess.frame.contentWindow.QFCap = (name,on) => {
      muteCalls.push([name,on]);
      return on ? true : new Promise(done => { window.finishMute = done; });
    };
  });
  await page.locator(settings).click();
  await page.locator(cap).click();
  await expect(page.locator(status)).toHaveText('已开启');
  const sample = signal => page.evaluate(s => updateSessionReadiness(document.getElementById('view'), s, s==='connected', performance.now()), signal);
  await sample('videopending');
  await expect(page.locator(cap)).toBeDisabled({timeout:1500});
  await expect(page.locator(status)).toHaveText('连接未就绪');
  await sample('connected');
  await expect(page.locator(cap)).toBeDisabled();
  await sample('connected');
  await expect(page.locator(status)).toHaveText('已存偏好，效果未确认');
  await page.locator(cap).click();
  await expect(page.locator(status)).toHaveText('等待确认');
  await page.evaluate(() => { setLost(document.getElementById('view')); finishMute(true); });
  await expect(page.locator(cap)).not.toHaveAttribute('aria-busy','true');
  await expect(page.locator(cap)).toBeDisabled();
  await expect(page.locator(status)).toHaveText('连接未就绪');
  expect(await page.evaluate(() => [sessCaps().mute,muteCalls])).toEqual([true,[['mute',true],['mute',false]]]);
});
test('quality receipt: a refused ACK is not an applied upgrade in the drawer', async ({page}) => {
  await readyCapSession(page);
  await page.evaluate(async () => {
    const probe = Sess.qualityCtl = QFQualityProbe({
      sessionId:'local-fixture',
      fetchFn:async url => {
        const reply = url.endsWith('/probe') ? {ok:true,tier:'balanced',decision:{decision:null,reason:'hold'}} :
          url.endsWith('/upgrade') ? {ok:true,decision:'upgrade-to',decisionId:'sample',from:'balanced',to:'clear'} :
          {ok:false,code:'ACK_EXPIRED'};
        return new Response(JSON.stringify(reply), {status:200});
      },
    });
    probe.start();
    await probe.sendOnce();
    Sess.refreshQuality();
  });
  await page.locator(settings).click();
  const upgrade = page.locator('#qfQualityUpgrade');
  await expect(upgrade).toBeEnabled();
  await upgrade.click();
  await expect(page.locator('#toasts')).toContainText('未收到有效的画质升档确认', {timeout:1500});
  await expect(page.locator('#toasts')).not.toContainText('画质策略已升档');
  await expect(page.locator('#qfQualityTier')).toHaveText('策略档位：均衡');
  await expect(upgrade).toBeEnabled();
});
test('preferences cannot masquerade as an applied effect; false, void, reject and true', async ({ page }) => {
  await readyCapSession(page);
  await page.evaluate(() => {
    localStorage.setItem('qfSessCaps', '{"mute":true}');
    const results = [() => false, () => undefined, () => Promise.reject(Error('fixture')), () => Promise.resolve(true)];
    Sess.frame.contentWindow.QFCap = () => results.shift()();
  });
  await page.locator(settings).click();
  await expect(page.locator(status)).toHaveText('已存偏好，效果未确认');
  for (const label of ['未生效，请重试','未收到确认','未生效，请重试']) {
    await page.locator(cap).click();
    await expect(page.locator(status)).toHaveText(label);
    await expect(page.locator(cap)).toHaveAttribute('aria-checked','true');
  }
  await page.locator(cap).click();
  await expect(page.locator(status)).toHaveText('已关闭');
  await expect(page.locator(cap)).toHaveAttribute('aria-checked','false');
});
test('pending bridge and stale replies never flip a later UI', async ({ page }) => {
  await readyCapSession(page);
  await page.evaluate(() => {
    Sess.frame.contentWindow.QFCap = () => new Promise(resolve => { window.finishSample = resolve; });
  });
  await page.locator(settings).click();
  await page.locator(cap).click();
  await expect(page.locator(cap)).toBeDisabled();
  await expect(page.locator(status)).toHaveText('等待确认');
  await page.evaluate(() => { Sess.capUI.refresh(true); window.finishSample(true); });
  await expect(page.locator(status)).toHaveText('状态未确认');
  await expect(page.locator(cap)).toHaveAttribute('aria-checked','false');
});
test('unavailable storage never pretends a preference was saved', async ({ page }) => {
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw Error('unavailable'); }; });
  await page.locator(settings).click();
  await page.locator(cap).click();
  await expect(page.locator(status)).toHaveText('未接入，偏好保存失败');
  await expect(page.locator(cap)).toHaveAttribute('aria-checked','false');
});
test('no probe, ambiguous success, policy-only upgrade and network error', async ({ page }) => {
  await page.locator(settings).click();
  const button = page.locator('#qfQualityUpgrade');
  await expect(button).toBeDisabled();
  await expect(page.locator('#qfQualityTier')).toHaveText('暂无可确认的画质策略');
  await page.evaluate(() => {
    const results = [{ok:true},{ok:true,decision:'upgrade-to',decisionId:'sample',to:'clear'},{ok:false,code:'NETWORK_ERROR'}];
    Sess.state = 'connected';
    Sess.sm = QFSessionSM();
    for (let n=1;n<=2;n++) Sess.sm.observe('connected', {inputReady:true}, n);
    Sess.qualityCtl = {running:true,tier:'balanced',policyFresh:()=>true,upgrade:async function () {
      const result = results.shift(); if (result.to) this.tier = result.to; return result;
    }};
    Sess.refreshQuality();
  });
  await button.click();
  await expect(page.locator('#toasts')).toContainText('未收到有效的画质升档确认');
  await button.click();
  await expect(page.locator('#qfQualityTier')).toContainText('策略档位：清晰');
  await expect(page.locator('#toasts')).toContainText('实际清晰度以画面为准');
  await button.click();
  await expect(page.locator('#toasts')).toContainText('网络异常');
});
test('browser shortcut boundary and active-session unload protection', async ({ page }) => {
  expect(await page.evaluate(() => {
    const check = () => !window.dispatchEvent(new Event('beforeunload', { cancelable:true }));
    const protectedStatuses = ['connected','connecting','lost','failed'].map(state => { Sess.state = state; return check(); });
    const nativeKey = document.dispatchEvent(new KeyboardEvent('keydown', {key:'k',ctrlKey:true,cancelable:true,bubbles:true}));
    teardownSession();
    return [protectedStatuses, nativeKey, !document.querySelector('#qfQuickJump'), check()];
  })).toEqual([[true,true,true,false],true,true,false]);
});
test('badge stops claiming a connection after a gap and waits for two fresh samples', async ({ page }) => {
  expect(await page.evaluate(() => {
    const view = document.getElementById('view');
    Sess.sm = QFSessionSM({now:0});
    return [['connected',true],['connected',true],['connected',false],['blank',false],['connected',true],['connected',true]].map(([signal,input], i) => {
      updateSessionReadiness(view, signal, input, i + 1);
      return document.getElementById('qfBadgeTxt').textContent;
    });
  })).toEqual(['画面确认中','会话已连接','输入待确认','画面确认中','画面确认中','会话已连接']);
});
test('short-screen failure takes focus, exposes only true facts and keeps actions reachable', async ({ page }) => {
  await page.setViewportSize({width:667,height:320});
  await page.locator(settings).click();
  await page.evaluate(() => {
    Sess.nodeid = 'private-device-sample';
    showSessionMask(document.getElementById('view'), 'TIMEOUT_INPUT_READY',
      {stage:'input-ready', elapsedMs:21100, connectN:2});
  });
  const mask = page.locator('#qfMask');
  await expect(mask).toBeFocused();
  await expect(page.locator(sheet)).toBeHidden();
  await expect(page.locator('#qfFrame')).toHaveAttribute('inert','');
  await expect(mask).toContainText('TIMEOUT_INPUT_READY');
  await expect(mask).toContainText('本次连接累计 21 秒');
  await expect(mask).toContainText('已尝试连接 2 次');
  await expect(mask).not.toContainText('private-device-sample');
  await expect(mask).not.toContainText('已自动重载');
  await expect(page.locator('#qfMaskT')).toBeInViewport();
  const copy = page.locator('[data-act="copy-log"]');
  await copy.focus();
  await expect(copy).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-act="retry"]')).toBeFocused();
});
test('a global dialog consumes Escape before the session sheet', async ({ page }) => {
  await page.locator(settings).click();
  await page.evaluate(() => { showModal('Local dialog', '<p>Sample</p>'); });
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalRoot .mask')).toHaveCount(0);
  await expect(page.locator(sheet)).toBeVisible();
  await expect(page.locator('#qfFrame')).toHaveAttribute('inert','');
  await page.keyboard.press('Escape');
  await expect(page.locator(sheet)).toBeHidden();
  await expect(page.locator(settings)).toBeFocused();
});

for (const source of ['back', 'disconnect', 'history']) {
  test('exit confirmation preserves the session and returns focus from ' + source, async ({ page }) => {
    await page.evaluate(() => { Sess.state = 'connected'; Sess.kind = 'files'; });
    const back = page.locator('.sv-bar [data-act="back"]');
    const opener = source === 'history' ? back : page.locator('.sv-bar [data-act="' + source + '"]');
    if (source === 'history') {
      await page.locator('#qfFrame').focus();
      await page.evaluate(() => {
        Sess.name = 'local-view';
        history.pushState({ qfSessTrap: 1 }, '', location.href);
        history.back();
      });
    } else await opener.click();
    await expect(page.locator('#qfCfCancel')).toBeFocused();
    await expect(page.locator('#qfFrame')).toHaveAttribute('inert', '');
    await expect(page.locator('#qfCfSub')).toContainText('传输将中断');
    await expect(page.locator('#qfCfSub')).not.toContainText('浏览器返回也会结束会话');
    await expect(page.locator('#qfScrimConfirm [role=dialog]')).toHaveAttribute('aria-describedby', 'qfCfSub');
    if (source === 'history') await page.evaluate(() => history.back());
    else if (source === 'disconnect') await page.locator('#qfCfCancel').click();
    else await page.keyboard.press('Escape');
    await expect(page.locator('#qfScrimConfirm')).toBeHidden();
    await expect(page.locator('#qfFrame')).not.toHaveAttribute('inert', '');
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => Sess.active && Sess.state === 'connected')).toBe(true);
    await intact(page);
  });
}
for (const [width, height, state] of [[667,320,'connecting'],[320,250,'connected'],[768,360,'connected']]) {
  test('exit confirmation keeps all enlarged actions and warnings reachable at ' + width + 'x' + height, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(s => {
      Sess.state = s; Sess.kind = 'files';
      for (const el of document.querySelectorAll('#qfScrimConfirm h3, #qfScrimConfirm p, #qfScrimConfirm button'))
        el.style.fontSize = el.tagName === 'H3' ? '26px' : '22px';
    }, state);
    await page.locator('.sv-bar [data-act="disconnect"]').click();
    await expect(page.locator('#qfCfCancel')).toBeFocused();
    await expect(page.locator('#qfCfTtl')).toHaveText(state === 'connecting' ? '取消连接？' : '断开连接？');
    // The safe initial focus must not scroll the question off the top.
    await expect(page.locator('#qfCfTtl')).toBeInViewport({ ratio: 0.98 });
    const dialog = page.locator('#qfScrimConfirm [role=dialog]');
    expect(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight + 1 || getComputedStyle(el).overflowY === 'auto')).toBe(true);
    for (const id of ['qfCfTtl','qfCfSub','qfDiscGo','qfDiscList','qfCfCancel']) {
      const item = page.locator('#' + id);
      await item.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
      expect(await item.evaluate(el => {
        const r = el.getBoundingClientRect(), b = el.closest('[role=dialog]').getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2);
        return el.contains(hit) && r.left >= b.left - 1 && r.right <= b.right + 1 &&
          el.scrollWidth <= el.clientWidth + 1 && (el.tagName !== 'BUTTON' ||
          (r.height >= 44 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1 && el.scrollHeight <= el.clientHeight + 1));
      }), id).toBe(true);
    }
    await page.locator('#qfCfCancel').click();
    await intact(page);
  });
}

// Controlled HTTP responses only; no remote engine, account, or real input.
// Drive the actual sentinel, browser fetch, session badge and settings drawer.
async function qualityFixture(page) {
  const origin = 'https://quality.fixture.invalid';
  const f = { requests: [], errors: [], outside: [] };
  page.on('pageerror', err => f.errors.push(err.message));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/*', route => {
    const url = new URL(route.request().url()), p = url.pathname;
    if (url.origin !== origin) { f.outside.push(url.origin); return route.abort(); }
    if (p === '/license/api/session/probe') { f.requests.push(route); return; }
    if (p === '/frame') return route.fulfill({ contentType:'text/html',
      body:'<span id="deskstatus">Connected</span><canvas id="Desk" width="0" height="0"></canvas>' });
    if (p === '/' || /^\/[\w.-]+\.(js|css|ico|png)$/.test(p))
      return route.fulfill({ path:fileURLToPath(new URL('../' + (p === '/' ? 'index.html' : p.slice(1)), import.meta.url)) });
    return route.fulfill({ status:404, json:{ok:false} });
  });
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  await setup(page, origin);
  await page.evaluate(async () => {
    const frame = Sess.frame;
    await new Promise(done => {
      frame.onload = () => done();
      frame.removeAttribute('srcdoc');
      frame.src = '/frame?node=&qfm=frame';
    });
    frame.contentWindow.desktop = {}; // presence marker, no methods
    Sess.vm = 11; Sess.nodeid = ''; Sess.sm = QFSessionSM();
    Sess.state = 'connecting'; Sess.t0 = performance.now();
    startSentinel(document.getElementById('view'));
  });
  const tick = () => page.clock.runFor(250);
  await tick();
  expect(await page.evaluate(() => probeFrame())).toBe('videopending');
  expect(f.requests).toHaveLength(0);
  await page.evaluate(() => {
    const c = Sess.frame.contentDocument.getElementById('Desk');
    c.width = 640; c.height = 480;
  });
  await tick();
  expect(f.requests).toHaveLength(0);
  await tick();
  await expect.poll(() => f.requests.length).toBe(1);
  await expect(page.locator('#qfBadgeTxt')).toHaveText('会话已连接');
  return f;
}
const qualityTier = '#qfQualityTier', qualityUp = '#qfQualityUpgrade', bp = '#qfQualityBp';
const hold = {ok:true,tier:'clear',decision:{decision:null,reason:'hold'},backpressure:{level:'L2',action:'reduce-resolution-bitrate'}};
async function unavailable(page) {
  await expect(page.locator(qualityTier)).toHaveText('暂无可确认的画质策略', {timeout:1500});
  await expect(page.locator(qualityUp)).toBeDisabled();
  await expect(page.locator(bp)).toBeEmpty();
}
test('quality feedback requires current HTTP evidence and a ready frame, then expires', async ({page}) => {
  const f = await qualityFixture(page);
  await unavailable(page);
  await f.requests[0].fulfill({status:503,json:{ok:false}});
  await page.clock.runFor(1000);
  await expect.poll(() => f.requests.length).toBe(2);
  await unavailable(page);
  await f.requests[1].fulfill({json:hold});
  await expect(page.locator(qualityTier)).toHaveText('策略档位：清晰');
  await expect(page.locator(qualityUp)).toBeEnabled();
  await expect(page.locator(bp)).toContainText('L2');
  await page.evaluate(() => { Sess.frame.contentDocument.getElementById('Desk').width = 0; });
  await page.clock.runFor(250);
  await expect(page.locator('#qfBadgeTxt')).toHaveText('画面确认中');
  await unavailable(page);
  await page.evaluate(() => { Sess.frame.contentDocument.getElementById('Desk').width = 640; });
  await page.clock.runFor(250);
  await unavailable(page);
  await page.clock.runFor(250);
  await expect(page.locator(qualityUp)).toBeEnabled();
  await page.clock.fastForward(10001);
  await unavailable(page);
  expect([f.errors, f.outside]).toEqual([[],[]]);
});
test('quality probe stops on loss and terminal failure; late results cannot revive it', async ({page}) => {
  const f = await qualityFixture(page);
  await page.evaluate(() => {
    window.oldQuality = Sess.qualityCtl;
    Sess.frame.contentDocument.getElementById('deskstatus').textContent = 'Disconnected';
  });
  await page.clock.runFor(250);
  await expect(page.locator('#qfBadgeTxt')).toHaveText('重连中');
  expect(await page.evaluate(() => oldQuality.running)).toBe(false);
  await unavailable(page);
  await page.clock.runFor(1100);
  expect(f.requests).toHaveLength(1);
  await page.evaluate(() => { Sess.frame.contentDocument.getElementById('deskstatus').textContent = 'Connected'; });
  await page.clock.runFor(500);
  await expect.poll(() => f.requests.length).toBe(2);
  await f.requests[0].fulfill({json:hold});
  await unavailable(page);
  await f.requests[1].fulfill({json:{...hold,tier:'smooth',backpressure:{level:null}}});
  await expect(page.locator(qualityTier)).toHaveText('策略档位：流畅');
  await expect(page.locator(bp)).toBeEmpty();
  await page.evaluate(() => { Sess.state = 'failed'; showSessionMask(document.getElementById('view'), 'FAIL', null); });
  await expect(page.locator('#qfBadgeTxt')).not.toHaveText('会话已连接');
  await unavailable(page);
  await page.clock.runFor(2000);
  expect(f.requests).toHaveLength(2);
  expect([f.errors, f.outside]).toEqual([[],[]]);
});
test('settings icons and enlarged policy feedback stay readable across rotation', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:320,height:578});
  const f = await qualityFixture(page);
  await f.requests[0].fulfill({json:hold});
  await expect(page.locator(bp)).toContainText('建议：降低分辨率和码率');
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('#qfScrimSettings [role=status],#qfQualityUpgrade'))
      Object.assign(el.style, {fontSize:'28px',lineHeight:'1.4'});
  });
  await page.locator(settings).click();
  await page.clock.runFor(200);
  const close = page.getByRole('button', {name:'关闭',exact:true}).and(page.locator(sheet + ' .sv-sheet__x'));
  for (const [width,height] of [[320,578],[667,320],[320,250]]) {
    await page.setViewportSize({width,height});
    for (const el of [page.locator(qualityTier).locator('..'),page.locator(qualityUp),close]) {
      await el.evaluate(n => n.scrollIntoView({block:'center'}));
      expect(await el.evaluate(n => {
        const b = n.getBoundingClientRect(), hit = document.elementFromPoint(b.left + b.width/2, b.top + b.height/2);
        return n.contains(hit) && b.top >= 0 && b.bottom <= innerHeight + 1 && b.right <= innerWidth + 1 &&
          n.scrollWidth <= n.clientWidth + 1 && n.scrollHeight <= n.clientHeight + 1 &&
          (n.tagName !== 'BUTTON' || (b.height >= 44 && b.width >= 44));
      }), 'viewport ' + width + 'x' + height + ' ' + await el.evaluate(n => n.id || n.className)).toBe(true);
    }
    await expect(close.locator('svg')).toBeVisible();
  }
  await close.click();
  await expect(page.locator(settings)).toBeFocused();
  expect([f.errors, f.outside]).toEqual([[],[]]);
});
