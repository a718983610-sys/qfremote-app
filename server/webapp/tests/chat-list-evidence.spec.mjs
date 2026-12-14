// Actual SPA chat entry with a synthetic read-only list; all external traffic is blocked.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const origin = 'http://127.0.0.1:18778';
const list = '#chList', note = '#chListNotice', retry = '#ch-retry';
const a = {name:'fixture-alice',type:'user'};
const reply = (json,status=200) => ({status,json});
async function mount(page, initial) {
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.routeWebSocket('**/*', r => r.close());
  await page.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.origin !== origin || !/^\/(?:[\w.-]+\.(?:js|mjs|css|html|ico)|locales\/[\w.-]+\.json)$/.test(u.pathname)) return r.abort();
    return r.fulfill({path:fileURLToPath(new URL(u.pathname.slice(1),root))});
  });
  await page.goto(origin + '/index.html');
  await page.waitForSelector('.authwrap');
  await page.evaluate(async resp => {
    document.getElementById('authRoot').hidden = true;
    document.getElementById('shellRoot').hidden = false;
    Object.assign(S,{auth:'in',user:'fixture',route:{name:'chat'},
      license:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    checkSession = async () => true;
    chBootChat = async () => { CH.locked = false; CH.historyLoaded = true; };
    const h = window.h = {resp,requests:0,refresh:() => CHV.hooks.refreshList()};
    chatApi = async p => {
      if (p === '/chat/api/friends') { h.requests++; return h.take ? h.take() : h.resp; }
      return {status:200,json:{ok:true,conversations:[]}};
    };
    await Views.chat(document.getElementById('view'), '');
  },initial);
  return errors;
}
test('B29 HTTP 200 business failure does not mimic empty; confirmed empty is authoritative', async ({page}) => {
  const errors = await mount(page,reply({ok:false,code:'UNAVAILABLE'}));
  await expect(page.locator(note)).toContainText('未收到可确认的会话列表');
  await expect(page.locator(list)).not.toContainText('暂无会话');
  await page.evaluate(() => h.resp = {status:200,json:{ok:true,peers:[],friends:['ghost-fixture']}});
  await page.locator(retry).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(list)).toContainText('暂无会话');
  await expect(page.locator('[data-peer]')).toHaveCount(0);
  await expect(page.locator('#chListTitle')).toBeFocused();
  expect(errors).toEqual([]);
});
test('B29 malformed primary data cannot be bypassed by legacy names; legitimate legacy system entry stays labelled', async ({page}) => {
  const errors = await mount(page,reply({ok:true,peers:[null],friends:['ghost-fixture']}));
  await expect(page.locator(note)).toBeVisible();
  await expect(page.locator('[data-peer]')).toHaveCount(0);
  await page.evaluate(() => h.resp = {status:200,json:{ok:true,friends:['qf-support','fixture-bob']}});
  await page.locator(retry).click();
  await expect(page.locator('[data-peer="qf-support"]')).toContainText('只读查看');
  await expect(page.locator('[data-peer="fixture-bob"]')).toBeVisible();
  expect(errors).toEqual([]);
});
test('B29 failed later read retains real prior rows with an explicit retry, not an undated empty result', async ({page}) => {
  const errors = await mount(page,reply({ok:true,peers:[a]}));
  const prior = page.locator('[data-peer="fixture-alice"]');
  await expect(prior).toBeVisible();
  await page.evaluate(() => {
    h.resp = {status:200,json:{ok:true,peers:[{name:'bad'},{name:'bad'}]}};
    h.refresh();
  });
  await expect(page.locator(note)).toContainText('保留上次确认的会话');
  await expect(prior).toBeVisible();
  await expect(page.locator('[data-peer="bad"]')).toHaveCount(0);
  await page.evaluate(() => h.resp = {status:200,json:{ok:true,peers:[]}});
  await page.locator(retry).click();
  await expect(page.locator(list)).toContainText('暂无会话');
  await expect(page.locator(note)).toBeHidden();
  await expect(prior).toHaveCount(0);
  expect(errors).toEqual([]);
});
test('B29 an old pending failure cannot overwrite a newer successful list', async ({page}) => {
  const errors = await mount(page,reply({ok:true,peers:[a]}));
  await expect(page.locator('[data-peer="fixture-alice"]')).toBeVisible();
  await page.evaluate(() => {
    h.take = () => new Promise(done => { h.old = done; });
    h.refresh();
    h.take = null;
    h.resp = {status:200,json:{ok:true,peers:[{name:'fixture-bob'}]}};
    h.refresh();
  });
  await expect(page.locator('[data-peer="fixture-bob"]')).toBeVisible();
  await page.evaluate(async () => {
    h.old({status:503,json:{ok:false}});
    await new Promise(done => requestAnimationFrame(done));
  });
  await expect(page.locator(note)).toBeHidden();
  await expect(page.locator('[data-peer="fixture-bob"]')).toBeVisible();
  expect(errors).toEqual([]);
});
