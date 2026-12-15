/**
 * Browser simulation of the Windows toolbar and session bar.
 * This is Chrome headless, not an Electron window and not a real device.
 * Candidate 824594a is not in this repository, so the existing More menu
 * is not rewritten. Escape dismissal of that menu stays in the native menu.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const windowsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.env.NARROW_OUT || path.join(windowsDir, 'test', 'narrow-layout-out');
const TOOLBAR_STUB = `window.__menu=null;window.__cancelled=0;window.qfNav={
  getAutoLaunch(){return Promise.resolve(false)},setAutoLaunch(){},
  getVersion(){return Promise.resolve('3.0.0-browser-sim')},
  getUiState(){return Promise.resolve(null)},getUpdateState(){return Promise.resolve(null)},
  getProbe(){return Promise.resolve(null)},
  onStatus(fn){window.__onStatus=fn},onViewState(fn){window.__onView=fn},
  onMainMaximized(){},onThemeState(){},onThemeMode(){},onProbeState(){},onShotFeedback(){},
  onZoomState(){},onFsState(){},onTopState(){},onUpdateState(){},onAdminState(){},
  showOverflowMenu(items,x,y){window.__menu={items,x,y};const b=document.getElementById('moreBtn');if(b)b.setAttribute('aria-expanded','true')},
  cancelReconnect(){window.__cancelled++},
  go(){},zoom(){},homePage(){},friends(){},forum(){},register(){},openLock(){},
  screenshot(){},toggleTheme(){},openAbout(){},openAdmin(){},toggleTop(){},toggleFullscreen(){},win(){}
};`;
const SESSION_STUB = `window.__clicked=[];window.qfSessionBar={
  onState(fn){window.__onState=fn},onTheme(){},
  dock(){window.__clicked.push('dock')},minimize(){window.__clicked.push('min')},
  maximize(){window.__clicked.push('max')},fullscreen(){window.__clicked.push('full')},
  back(){window.__clicked.push('back')}
};`;

function serve(root) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(root + path.sep) && file !== root) {
      res.writeHead(403).end();
      return;
    }
    fs.readFile(file, (err, bytes) => {
      if (err) { res.writeHead(404).end(); return; }
      const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' }[path.extname(file)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type }).end(bytes);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function waitForPort(dir) {
  const file = path.join(dir, 'DevToolsActivePort');
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(file)) {
        clearInterval(timer);
        resolve(Number(fs.readFileSync(file, 'utf8').split('\n')[0]));
      } else if (Date.now() - start > 10000) {
        clearInterval(timer);
        reject(new Error('Chrome did not open a DevTools port'));
      }
    }, 50);
  });
}

class Page {
  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const item = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) item.reject(new Error(JSON.stringify(msg.error)));
        else item.resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async open(url, stub, width, height) {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: stub });
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await this.send('Page.navigate', { url });
    await this.eval(`new Promise((resolve) => {
      if (document.readyState === 'complete') resolve();
      else addEventListener('load', () => resolve(), { once: true });
    })`);
    await this.eval(`document.body && (document.body.style.animation = 'none')`);
    await this.frames(2);
  }
  eval(expression) {
    return this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      .then((result) => {
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
      });
  }
  frames(n) {
    return this.eval(`new Promise((resolve) => {
      let left = ${n};
      function step() { if (--left <= 0) resolve(); else requestAnimationFrame(step); }
      requestAnimationFrame(step);
    })`);
  }
  async shot(name) {
    const image = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(outDir, name);
    fs.writeFileSync(file, Buffer.from(image.data, 'base64'));
    return file;
  }
  key(type, key, code, extra = {}) {
    return this.send('Input.dispatchKeyEvent', { type, key, code, ...extra });
  }
}

async function connect(browserWs, targetId) {
  const list = await (await fetch(browserWs.replace('ws://', 'http://').replace(/\/devtools\/browser\/.*$/, '/json/list'))).json();
  const page = list.find((item) => item.id === targetId);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  return new Page(ws);
}

function hitScript(ids) {
  return `(() => {
    function hit(id) {
      const el = document.getElementById(id);
      if (!el) return { id, missing: true };
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const visible = style.display !== 'none' && style.visibility !== 'hidden' && r.width >= 16 && r.height >= 16;
      const cx = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
      const cy = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const top = document.elementFromPoint(cx, cy);
      const clickable = visible && r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1
        && !!top && (top === el || el.contains(top));
      const parts = id === 'status' ? ['statusTx', 'statusShort', 'statusCancel'].map((childId) => {
        const child = document.getElementById(childId);
        if (!child) return { id: childId, missing: true };
        const cr = child.getBoundingClientRect();
        const cs = getComputedStyle(child);
        return { id: childId, display: cs.display, text: (child.textContent || '').slice(0, 80),
          w: Math.round(cr.width), h: Math.round(cr.height) };
      }) : [];
      return { id, visible, clickable, text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
        label: el.getAttribute('aria-label'), left: Math.round(r.left), right: Math.round(r.right),
        w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, parts };
    }
    return ${JSON.stringify(ids)}.map(hit);
  })()`;
}

test('browser simulation keeps reconnect status and window keys inside 640 and 900', async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const server = await serve(windowsDir);
  const port = server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-chrome-'));
  const chrome = spawn('google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  const report = { environment: 'google-chrome headless browser simulation; not Electron and not a real device', shots: [], cases: [] };
  try {
    const debugPort = await waitForPort(profile);
    const version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
    const browser = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      browser.addEventListener('open', resolve, { once: true });
      browser.addEventListener('error', reject, { once: true });
    });
    const browserPage = new Page(browser);
    async function load(file, stub, width, height) {
      const created = await browserPage.send('Target.createTarget', { url: 'about:blank' });
      const page = await connect(`http://127.0.0.1:${debugPort}/json/list`, created.targetId);
      await page.open(`http://127.0.0.1:${port}/${file}`, stub, width, height);
      return { page, targetId: created.targetId };
    }
    const states = [
      ['reconnecting', { state: 'reconnecting', attempt: 2, maxAttempts: 5 }],
      ['failed', { state: 'reconnect-failed', attempt: 5, maxAttempts: 5 }],
      ['stopped', { state: 'reconnect-stopped', reason: 'QFR_TICKET_EXPIRED' }],
    ];
    const toolbarIds = ['status', 'statusCancel', 'pin', 'fs', 'winMax'];
    for (const [width, mode] of [[900, 'main']]) {
      const { page, targetId } = await load('toolbar.html', TOOLBAR_STUB, width, 52);
      await page.eval(`window.__onView('session', { title: '设备 A', focus: false })`);
      await page.frames(2);
      for (const [name, payload] of states) {
        await page.eval(`window.__onStatus(${JSON.stringify(payload)})`);
        await page.frames(2);
        const hits = await page.eval(hitScript(toolbarIds));
        const file = await page.shot(`${mode}-${width}-${name}.png`);
        report.shots.push(file);
        report.cases.push({ surface: 'toolbar.html', mode, width, state: name, hits });
        const status = hits.find((item) => item.id === 'status');
        const cancel = hits.find((item) => item.id === 'statusCancel');
        assert.equal(status.visible, true, JSON.stringify(status));
        assert.ok(status.left >= 0 && status.right <= status.vw, JSON.stringify(status));
        const phrase = name === 'reconnecting' ? /重连/ : name === 'failed' ? /失败/ : /已停/;
        assert.match(status.label || '', phrase, JSON.stringify(status));
        const shown = (status.parts || []).some((part) => part.id !== 'statusCancel' && part.display !== 'none' && part.w > 0 && phrase.test(part.text || ''));
        assert.equal(shown, true, JSON.stringify(status));
        if (name === 'reconnecting') assert.equal(cancel.clickable, true, JSON.stringify(cancel));
        else assert.equal(cancel.visible, false, JSON.stringify(cancel));
        for (const id of ['pin', 'fs', 'winMax']) {
          const item = hits.find((hit) => hit.id === id);
          assert.equal(item.clickable, true, JSON.stringify(item));
        }
      }
      if (mode === 'main') {
        await page.eval(`window.__onView('console'); document.getElementById('updBadge').classList.add('show'); document.getElementById('adminBtn').style.display='';`);
        await page.frames(3);
        const keys = await page.eval(`(() => {
          const more = document.getElementById('moreBtn');
          more.focus();
          return { display: getComputedStyle(more).display, active: document.activeElement && document.activeElement.id };
        })()`);
        report.cases.push({ surface: 'toolbar.html', mode, keyboard: keys });
        assert.notEqual(keys.display, 'none', 'More stayed hidden at 900');
        assert.equal(keys.active, 'moreBtn');
        await browserPage.send('Target.activateTarget', { targetId });
        await page.send('Page.bringToFront');
        await page.key('rawKeyDown', 'Enter', 'Enter', { windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await page.key('char', 'Enter', 'Enter', { text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await page.key('keyUp', 'Enter', 'Enter', { windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await page.frames(1);
        const opened = await page.eval(`({
          menu: window.__menu,
          expanded: document.getElementById('moreBtn').getAttribute('aria-expanded'),
          active: document.activeElement && document.activeElement.id
        })`);
        report.cases.push({ surface: 'toolbar.html', mode, opened });
        assert.ok(opened.menu && opened.menu.items.length > 0, JSON.stringify(opened));
        assert.equal(opened.active, 'moreBtn');
        await page.key('keyDown', 'Escape', 'Escape', { windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await page.key('keyUp', 'Escape', 'Escape', { windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        const after = await page.eval(`({
          active: document.activeElement && document.activeElement.id,
          note: 'Escape closes the native Electron menu, which this browser simulation does not host. Focus stays on More.'
        })`);
        report.cases.push({ surface: 'toolbar.html', mode, escape: after });
        assert.equal(after.active, 'moreBtn');
      }
      await browserPage.send('Target.closeTarget', { targetId });
      page.ws.close();
    }
    const session = await load('session-bar.html', SESSION_STUB, 640, 40);
    for (const [name, state, phrase] of [['connecting', 'connecting', '连接中'], ['failed', 'failed', '连接失败'], ['lost', 'lost', '连接已断开']]) {
      await session.page.eval(`window.__onState({ detached: true, fullScreen: false, maximized: false, title: '设备 A', mode: '控制', state: ${JSON.stringify(state)} })`);
      await session.page.frames(1);
      const sessionHits = await session.page.eval(hitScript(['dot', 'min', 'max', 'dock', 'full', 'back']));
      const sessionShot = await session.page.shot(`independent-640-${name}.png`);
      report.shots.push(sessionShot);
      report.cases.push({
        surface: 'session-bar.html', width: 640,
        state: name,
        note: '独立窗没有主窗的重连、失败、已停三态，这里核的是它自己的连接文案',
        hits: sessionHits,
      });
      const dot = sessionHits.find((hit) => hit.id === 'dot');
      assert.equal(dot.label, phrase, JSON.stringify(dot));
      assert.ok(dot.left >= 0 && dot.right <= dot.vw, JSON.stringify(dot));
      for (const id of ['min', 'max', 'back']) {
        const item = sessionHits.find((hit) => hit.id === id);
        assert.equal(item.clickable, true, JSON.stringify(item));
      }
    }
    await session.page.eval(`document.getElementById('min').click(); document.getElementById('back').click();`);
    const clicked = await session.page.eval('window.__clicked');
    assert.deepEqual(clicked, ['min', 'back']);
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    browser.close();
  } finally {
    chrome.kill();
    server.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
