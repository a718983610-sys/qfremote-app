import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://fixture.invalid';

function statusBody(over) {
  return Object.assign({
    ok: true,
    status: 'active',
    binding_state: 'ACTIVE',
    controllable: true,
    identity_confirmed: true,
    account_id: 'sample',
    device_name: 'FIXTURE-PC',
    device_id: 'fixture-device',
    key_id: 'k_fixture01',
    expires_at: null,
  }, over || {});
}

async function open(page, { status = statusBody(), agentOk = true, holdStatus = null } = {}) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript((ok) => {
    localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'sample', displayName: '隔离夹具' }));
    window.qfLea = {
      deviceInfo: async () => ({ device_id: 'fixture-device', device_name: 'FIXTURE-PC' }),
      ushStatus: async () => ({ ok: ok === true }),
    };
  }, agentOk);
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (req.method() !== 'GET') return route.fulfill({ status: 405, json: { ok: false } });
    if (p === '/' || /\.(mjs|js|css|png|html|json|ico|svg)$/.test(p)) {
      const file = path.resolve(web, p === '/' ? 'index.html' : p.slice(1));
      if (!file.startsWith(web) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
      return route.fulfill({ path: file });
    }
    if (p === '/license/api/me') return route.fulfill({ json: { ok: true, username: 'sample', hasKey: true, webEnabled: true, webBy: 'paid', maskedKey: 'FIXTURE-••••', decision: { allow: true, code: 'OK' } } });
    if (p === '/home/api/stats') return route.fulfill({ json: { ok: true, user: 'sample', displayName: '隔离夹具', devices: [], isAdmin: false } });
    if (p === '/license/api/transfers') return route.fulfill({ json: { ok: true, incoming: [] } });
    if (p === '/api/lea/v1/self-bind/status') {
      if (holdStatus) await holdStatus.gate;
      return route.fulfill({ json: typeof status === 'function' ? status() : status }).catch(() => {});
    }
    return route.fulfill({ status: 404, json: { ok: false } });
  });
  await page.goto(origin + '/#home');
  await expect(page.locator('#homeSec')).toBeVisible();
  await page.evaluate(() => { location.hash = '#profile'; });
  await expect(page.locator('#pf-lea-body')).toBeVisible();
  return { errors };
}

const card = (page) => page.locator('#pf-lea-body [data-claim-control]');

test('ready binding and a live assistant render the controllable card', async ({ page }) => {
  const r = await open(page);
  await expect(card(page)).toHaveAttribute('data-claim-control', 'true');
  await expect(card(page)).toHaveAttribute('data-lea-phase', 'controllable');
  await expect(card(page).locator('small')).toContainText('本机助手可以远程控制这台电脑');
  expect(r.errors).toEqual([]);
});

test('server controllable flag false does not render a control claim', async ({ page }) => {
  const r = await open(page, { status: statusBody({ controllable: false }) });
  await expect(card(page)).toHaveAttribute('data-claim-control', 'false');
  await expect(card(page)).toHaveAttribute('data-lea-phase', 'not-controllable');
  await expect(card(page).locator('b')).toContainText('当前不可控');
  await expect(card(page).locator('small')).not.toContainText('本机助手可以远程控制这台电脑');
  expect(r.errors).toEqual([]);
});

test('assistant offline does not render a control claim', async ({ page }) => {
  const r = await open(page, { agentOk: false });
  await expect(card(page)).toHaveAttribute('data-claim-control', 'false');
  await expect(card(page)).toHaveAttribute('data-lea-phase', 'agent-not-ready');
  expect(r.errors).toEqual([]);
});

test('status for another account does not render a control claim', async ({ page }) => {
  const r = await open(page, { status: statusBody({ account_id: 'fixture-other' }) });
  await expect(card(page)).toHaveAttribute('data-claim-control', 'false');
  await expect(card(page)).toHaveAttribute('data-lea-phase', 'identity-mismatch');
  await expect(card(page).locator('small')).not.toContainText('本机助手可以远程控制这台电脑');
  expect(r.errors).toEqual([]);
});

test('a late status after the session changes does not paint a control claim', async ({ page }) => {
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const r = await open(page, { holdStatus: { gate } });
  await expect.poll(() => page.locator('#pf-lea-body .skel').count()).toBeGreaterThan(0);
  await page.evaluate(() => { S.sessGen += 1; S.user = 'fixture-other'; });
  release();
  await page.waitForTimeout(300);
  await expect(page.locator('#pf-lea-body [data-claim-control="true"]')).toHaveCount(0);
  expect(r.errors).toEqual([]);
});
