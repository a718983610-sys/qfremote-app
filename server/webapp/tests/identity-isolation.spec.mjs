import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { createBootServer } from '../boot-data.mjs';

let server, baseURL;
test.beforeAll(async () => {
  server = createBootServer({
    webappDir: fileURLToPath(new URL('../', import.meta.url)),
    getSnapshot: async () => ({ user: 'alice', displayName: 'Alice', isAdmin: false, devices: [{ name: 'alice-pc' }] }),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

async function open(page) {
  await page.route('**/api/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false}' }));
  await page.route('**/license/api/me', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"username":"alice","hasKey":true,"webEnabled":true,"decision":{"allow":true,"code":"OK"}}' }));
  await page.goto(baseURL);
  await expect(page.locator('#shellRoot')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__qf.state().user)).toBe('alice');
}

test('server boot identity takes precedence over another account in the browser cache', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('qf-console-cache', JSON.stringify({ user: 'bob', displayName: 'Bob', isAdmin: true, points: { balance: 99 } })));
  // Keep verification offline so the assertion specifically checks boot/cache merging.
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false}' }));
  await page.goto(baseURL);
  await expect(page.locator('#loginForm')).toBeVisible();
  await expect(page.locator('#shellRoot')).toBeHidden(); // A boot snapshot alone is not a grant.
  expect(await page.evaluate(() => ({ user: S.user, name: S.displayName, admin: S.isAdmin, points: S.points || null })))
    .toEqual({ user: 'alice', name: 'Alice', admin: false, points: null });
});

test('switching conversations preserves each draft and isolates drafts between accounts', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const view = document.getElementById('view');
    view.innerHTML = '<div id="chMsgs"></div><input id="chInput"><button id="chSend">Send</button>';
    CHV = { view, hooks: {} }; CH.locked = false; CH.currentWith = 'peer-a';
    const input = document.getElementById('chInput');
    input.value = 'draft A';
    chOpenConversation('peer-b');
    const afterSwitch = input.value;
    input.value = 'draft B';
    chOpenConversation('peer-a');
    await new Promise((r) => setTimeout(r, 100));
    const restored = input.value;
    const a = await QFLocal.load('drafts', qfAccountStorageKey('chat:peer-a', 'alice'));
    const b = await QFLocal.load('drafts', qfAccountStorageKey('chat:peer-b', 'alice'));
    const other = await QFLocal.load('drafts', qfAccountStorageKey('chat:peer-a', 'bob'));
    return { afterSwitch, restored, a: a.text, b: b.text, other };
  });
  expect(result).toEqual({ afterSwitch: '', restored: 'draft A', a: 'draft A', b: 'draft B', other: null });
});

test('another account cannot overwrite device snapshots through cross-tab broadcast', async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await open(other);
  await page.evaluate(() => { QFStore.seedDocs({ devices: [{ name: 'alice-pc' }] }); window.seenForeign = false; QFLocal.onBroadcast((m) => { if (m.payload.user === 'bob') window.seenForeign = true; }); });
  await other.evaluate(() => QFLocal.broadcast('docs:devices', { user: 'bob', value: [{ name: 'bob-pc' }], updatedAt: Date.now() + 10000 }));
  await expect.poll(() => page.evaluate(() => window.seenForeign)).toBe(true);
  expect(await page.evaluate(() => QFStore.docs.devices.map((d) => d.name))).toEqual(['alice-pc']);
  await other.close();
});

test('a delayed send preserves the active conversation input and a newer draft', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const view = document.getElementById('view');
    view.innerHTML = '<input id="chInput">';
    CHV = { view, hooks: {} }; CH.currentWith = 'peer-a'; CH.locked = false;
    const input = document.getElementById('chInput'); input.value = 'sent text';
    window.QFChatCrypto = { sealMessage: () => ({ nonce: 'test', cipher: 'test' }) };
    chConvKey = async () => ({});
    cq = async () => ({ ok: true, id: 'm', at: 1, seq: 1 });
    let release, started;
    const inVault = new Promise((r) => { started = r; });
    chVaultAppend = async () => { started(); await new Promise((r) => { release = r; }); };
    chRefreshMeta = async () => {};
    const send = chSendMessage();
    await inVault;
    chSaveDraft('peer-a', 'newer draft');
    CH.currentWith = 'peer-b'; input.value = 'sent text';
    release(); await send;
    const draft = await QFLocal.load('drafts', qfAccountStorageKey('chat:peer-a', S.user));
    return { input: input.value, draft: draft.text };
  });
  expect(result).toEqual({ input: 'sent text', draft: 'newer draft' });
});
