// Offline mounted views. No host, production service, account or conversation.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const origin = 'http://127.0.0.1:18746';
const root = new URL('../', import.meta.url);
const stageKeys = ['resolving', 'preflight', 'iframe-attach', 'iframe-load', 'webapp-ready', 'peer-connecting', 'video-ready'];
const stageNames = ['解析设备', '检查设备在线状态', '加载控制台', '加载控制台页面', '启动控制台', '连接设备', '建立画面通道'];

async function mount(page, mode) {
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', r => {
    const url = new URL(r.request().url());
    if (url.origin !== origin) return r.abort();
    const p = url.pathname;
    if (p === '/chat' || p === '/chat/chat-client.js')
      return r.fulfill({path:fileURLToPath(new URL('../friends/chat/' + (p === '/chat' ? 'chat.html' : 'chat-client.js'), root))});
    if (p.startsWith('/chat/') && p.endsWith('.js'))
      return r.fulfill({contentType:'text/javascript', body:p === '/chat/crypto-core.js'
        ? 'window.QFChatCrypto={ready:async()=>{},sealMessage:()=>({nonce:"fixture",cipher:"fixture"})};' : ''});
    if (!/^\/(?:[\w.-]+\.(?:js|mjs|css|html|ico)|locales\/[\w.-]+\.json)$/.test(p)) return r.abort();
    return r.fulfill({path:fileURLToPath(new URL(p.slice(1), root))});
  });
  const standalone = mode === 'standalone';
  await page.goto(origin + (standalone ? '/chat' : '/index.html'));
  await page.waitForSelector(standalone ? '#loginView' : '.authwrap');
  if (mode === 'stages') {
    await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
    await page.clock.pauseAt(new Date('2026-01-01T00:00:02Z'));
  }
  await page.evaluate(async mode => {
    const peers = [{name:'peer-a'}, {name:'peer-b'}, {name:'qf-support', type:'system'}];
    window.pendingSends = [];
    window.recorded = [];
    const send = body => new Promise((resolve, reject) => pendingSends.push({body, resolve, reject}));
    if (mode === 'standalone') {
      Object.assign(state, {user:'fixture', locked:false, _peers:peers});
      convKey = async () => ({});
      api = async (method, path, data) => path === '/chat/api/send' ? send(data) : {ok:true};
      renderFriends = async () => renderFriendRows();
      vaultAppend = async (id, target, dir, at, text) => recorded.push([target, text]);
      markRead = async () => {};
      show('friendsView');
      renderFriendRows();
      return;
    }
    document.getElementById('authRoot').hidden = true;
    document.getElementById('shellRoot').hidden = false;
    const view = document.getElementById('view');
    if (mode === 'stages') {
      view.classList.add('view-session');
      await Views.session(view, '');
      if (Sess.maskCode !== 'NOT_FOUND') throw Error('fixture must not resolve');
      document.getElementById('qfMask').hidden = true;
      document.getElementById('qfConnecting').hidden = false;
      Object.assign(Sess, {active:true,state:'connecting',name:'测试设备'.repeat(30),t0:performance.now(),clickT0:performance.now()});
      return;
    }
    Object.assign(S, {auth:'in', user:'fixture', route:{name:'chat'}, license:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
    checkSession = async () => true;
    chBootChat = async () => { CH.locked = false; };
    chConvKey = async () => ({});
    window.QFChatCrypto = {sealMessage:()=>({nonce:'fixture',cipher:'fixture'})};
    chatApi = async (path, opts) => ({status:200,ok:true,json:path === '/chat/api/send' ? await send(opts.json) : {ok:true, peers}});
    chVaultAppend = async (id, target, dir, at, text) => recorded.push([target, text]);
    chMarkRead = chRefreshMeta = async () => {};
    await Views.chat(view, '');
  }, mode);
}

test('connecting: no invented percent; the title and list reflect the same signal', async ({page}) => {
  await mount(page, 'stages');
  for (const [i, key] of stageKeys.entries()) {
    const state = await page.evaluate(key => {
      const v = document.getElementById('view');
      setStage(v, key);
      refreshStageClock(v);
      const c = document.getElementById('qfConnecting');
      const row = c.querySelector('li.now');
      return {text:c.textContent, title:c.querySelector('.sv-connecting__t').textContent,
        current:row?.dataset.stage, label:row?.children[1].textContent, steps:c.querySelectorAll('li[aria-current="step"]').length,
        progress:c.querySelector('[role=progressbar]')?.hasAttribute('aria-valuenow')};
    }, key);
    expect(state.text).not.toMatch(/\d+%/);
    expect(state.title).toContain('正在' + stageNames[i] + '…（第 ' + (i + 1) + '/7 步）');
    expect(state).toMatchObject({current:key,label:stageNames[i],steps:1,progress:false});
  }
});

test('connecting: a skip is not success, a retry invalidates later stages; phase and total clocks differ', async ({page}) => {
  await mount(page, 'stages');
  const result = await page.evaluate(() => {
    const v = document.getElementById('view');
    const done = () => [...v.querySelectorAll('#qfStages .done')].map(x => x.dataset.stage);
    setStage(v, 'preflight');
    setStage(v, 'peer-connecting');
    const skipped = done();
    setStage(v, 'iframe-attach');
    Sess.clickT0 = performance.now() - 15000;
    Sess.stageAt = performance.now() - 2000;
    refreshStageClock(v);
    return {skipped, retried:done(), current:v.querySelector('#qfStages .now').dataset.stage,
      device:v.querySelector('#qfConnDev').textContent, timer:v.querySelector('#qfStages li.now .st-t').textContent};
  });
  expect(result).toMatchObject({skipped:['preflight'],retried:['preflight'],current:'iframe-attach',timer:'进行中 · 2 s'});
  expect(result.device).toContain('已用 15 秒');
});

test('connecting: long target fits inside the stage between controls on short and narrow screens', async ({page}) => {
  await mount(page, 'stages');
  await page.evaluate(() => {
    const v = document.getElementById('view');
    setStage(v,'preflight');
    Sess.clickT0 = performance.now() - 15000;
    refreshStageClock(v);
  });
  for (const [width,height] of [[320,250],[667,320],[320,568],[320,596],[320,844],[390,844],[1440,900]]) {
    await page.setViewportSize({width,height});
    const bad = await page.evaluate(() => {
      const panel = document.getElementById('qfConnecting'), b = panel.getBoundingClientRect();
      const marker = panel.querySelector('.sv-progress__bar')?.getAnimations()[0];
      // Exercise a point where the decorative marker moves past its clipped track.
      // scrollWidth includes that clipped child; measure the visible track and assert clipping.
      if (marker) { marker.pause(); marker.currentTime = 850; }
      const nodes = panel.querySelectorAll('.sv-connecting__t, #qfConnDev, .sv-progress, li');
      return [...nodes].filter(x => {
        const r = x.getBoundingClientRect();
        if (!r.height) return false;
        const outside = r.top < b.top-1 || r.bottom > b.bottom+1 || r.left < -1 || r.right > innerWidth+1;
        const overflow = x.classList.contains('sv-progress')
          ? !['hidden','clip'].includes(getComputedStyle(x).overflowX)
          : x.scrollWidth > x.clientWidth+1;
        return outside || overflow;
      }).map(x => x.tagName + '.' + x.className);
    });
    expect(bad, width + 'x' + height).toEqual([]);
    await expect(page.locator('.sv-connecting__t')).toBeVisible();
    await expect(page.locator('#qfConnDev')).toContainText('已用 15 秒');
  }
});

test('retry starts at actual resolution and ticks before the frame sentinel exists', async ({page}) => {
  await mount(page, 'stages');
  await page.evaluate(async () => {
    Object.assign(Sess, {nodeid:'',maskCode:'NOT_FOUND',state:'failed',t0:0});
    resolveDeviceId = () => new Promise(() => {});
    await retryFromMaskInner(document.getElementById('view'));
  });
  await page.clock.runFor(3100);
  await expect(page.locator('.sv-connecting__t')).toContainText('正在解析设备…（第 1/7 步）');
  await expect(page.locator('#qfConnDev')).toContainText('已用 3 秒');
  await expect(page.locator('#qfStages li.now .st-t')).toHaveText('进行中 · 3 s');
});

for (const mode of ['embedded','standalone']) {
  const solo = mode === 'standalone';
  const peer = name => solo ? '.friend[data-with="' + name + '"]' : '[data-peer="' + name + '"]';
  const input = solo ? '#msgInput' : '#chInput';
  const button = solo ? '#sendBtn' : '#chSend';
  const raw = '  保留原稿 💬  ';
  const begin = async page => {
    await mount(page, mode);
    await page.click(peer('peer-a'));
    await page.fill(input, raw);
    await page.click(button);
    await page.waitForFunction(() => pendingSends.length === 1);
  };
  const finish = async (page,kind,index=0) => page.evaluate(async ({kind,index}) => {
    const q = pendingSends[index];
    const ack = {ok:true,id:'fixture-' + index,at:1,seq:index+1,clientMessageId:q.body.clientMessageId};
    if (kind === 'offline') q.reject(Error('fixture offline'));
    else q.resolve(kind === 'malformed' ? {} : kind === 'rejected' ? {ok:false,msg:'fixture rejected'}
      : kind === 'wrong' ? {...ack,clientMessageId:'other'} : ack);
    await new Promise(r => setTimeout(r,0));
  }, {kind,index});

  test(mode + ': on failure A retains its exact draft after switching to B and read-only support', async ({page}) => {
    await begin(page);
    await page.click(peer('peer-b'));
    await expect(page.locator(input)).toHaveValue('');
    await page.fill(input, 'B only');
    await finish(page,'offline');
    await expect(page.locator(input)).toHaveValue('B only');
    await page.click(peer('qf-support'));
    await expect(page.locator(input)).toBeDisabled();
    await expect(page.locator(input)).toHaveValue('');
    await page.click(peer('peer-a'));
    await expect(page.locator(input)).toHaveValue(raw,{timeout:1500});
    await page.click(peer('peer-b'));
    await expect(page.locator(input)).toHaveValue('B only');
    expect(await page.evaluate(() => recorded)).toEqual([]);
  });

  test(mode + ': reject invalid or mismatched receipt; clear only after a real positive receipt', async ({page}) => {
    await begin(page);
    for (const [i,kind] of ['malformed','wrong','rejected','sent'].entries()) {
      if (i) await page.click(button);
      await page.waitForFunction(n => pendingSends.length === n,i+1);
      await finish(page,kind,i);
      expect(await page.inputValue(input),kind).toBe(kind === 'sent' ? '' : raw);
    }
    expect(await page.evaluate(() => recorded)).toEqual([['peer-a',raw.trim()]]);
  });

  test(mode + ': positive receipt clears the exact draft before a local history failure, never a newer edit', async ({page}) => {
    await begin(page);
    await page.evaluate(solo => {
      const fail = async () => { throw Error('local record failed'); };
      if (solo) vaultAppend = fail;
      else chVaultAppend = fail;
    },solo);
    await finish(page,'sent');
    expect(await page.inputValue(input)).toBe('');
    await expect(page.locator('#toasts')).toContainText('消息已发送，本地记录未能更新');
    await page.click(button);
    expect(await page.evaluate(() => pendingSends.length)).toBe(1);
    await page.click(peer('peer-b'));
    await page.click(peer('peer-a'));
    expect(await page.inputValue(input)).toBe('');
    await page.fill(input, raw);
    await page.click(button);
    await page.waitForFunction(() => pendingSends.length === 2);
    await page.fill(input, '第二条草稿');
    await finish(page,'sent',1);
    expect(await page.inputValue(input)).toBe('第二条草稿');
    await page.click(peer('peer-b'));
    await page.click(peer('peer-a'));
    await expect(page.locator(input)).toHaveValue('第二条草稿');
  });

  test(mode + ': parallel peers cannot bypass pending-send deduplication or clear newer edits', async ({page}) => {
    await begin(page);
    await page.click(peer('peer-b'));
    await page.fill(input, 'B');
    await page.click(button);
    await page.waitForFunction(() => pendingSends.length === 2);
    await page.click(peer('peer-a'));
    // 先核对 A 的原始草稿已恢复。textarea 的 fill 分为选择和插入两步，
    // 不让异步读库恰好落在两步之间，将“替换原稿”变成“追加在原稿后”。
    await expect(page.locator(input)).toHaveValue(raw);
    await page.fill(input, raw.trim());
    expect(await page.inputValue(input)).toBe(raw.trim());
    await page.click(button);
    expect(await page.evaluate(() => pendingSends.map(x=>x.body.to))).toEqual(['peer-a','peer-b']);
    await finish(page,'sent');
    expect(await page.inputValue(input)).toBe(raw.trim());
    await finish(page,'offline',1);
    await page.click(peer('peer-b'));
    await expect(page.locator(input)).toHaveValue('B');
  });

  if (!solo) for (const order of ['select-all', 'slow-store', 'ack-first']) {
    test('embedded: pending draft restore: ' + order, async ({page}) => {
      await begin(page);
      await page.click(peer('peer-b'));
      await page.evaluate(() => {
        const load = QFLocal.load.bind(QFLocal), keyA = qfAccountStorageKey('chat:peer-a', S.user);
        let held = false;
        QFLocal.load = (store, key) => {
          if (held || store !== 'drafts' || key !== keyA) return load(store, key);
          held = true;
          return new Promise(resolve => {
            load(store, key).then(d => { window.releaseDraft = () => resolve(d); window.savedDraft = d.text; });
          });
        };
        chOpenConversation('peer-a');
        const box = document.getElementById('chInput');
        window.restoreBusy = box.readOnly && box.getAttribute('aria-busy') === 'true';
      });
      await page.waitForFunction(() => !!window.releaseDraft);
      expect(await page.evaluate(() => [restoreBusy, savedDraft])).toEqual([true, raw]);
      const box = page.locator(input);
      if (order === 'select-all') {
        await box.focus();
        await page.keyboard.press('Control+a');
        await page.evaluate(() => releaseDraft());
        await expect(box).toHaveValue(raw);
        await expect(box).toBeEditable();
        await page.keyboard.insertText(raw.trim());
        await finish(page, 'sent');
        expect(await box.inputValue()).toBe(raw.trim());
      } else if (order === 'slow-store') {
        await expect(box).toBeEditable({timeout:2000});
        await box.fill('超时后新稿');
        await page.evaluate(() => releaseDraft());
        await finish(page, 'sent');
        expect(await box.inputValue()).toBe('超时后新稿');
      } else {
        await finish(page, 'sent');
        await page.evaluate(() => releaseDraft());
        await expect(box).toBeEditable();
        expect(await box.inputValue()).toBe('');
      }
      await expect(box).not.toHaveAttribute('aria-busy','true');
      expect(await page.evaluate(() => pendingSends.length)).toBe(1);
    });
  }

  test(mode + ': a failed original remains available without overwriting newer edits or leaking to B', async ({page}) => {
    await begin(page);
    const backup = page.locator(solo ? '#unconfirmed' : '#chUnconfirmed');
    await page.fill(input, 'newer draft');
    await finish(page, 'offline');
    await expect(page.locator(input)).toHaveValue('newer draft');
    await expect(backup).toBeVisible();
    await backup.locator('summary').click();
    await expect(backup.locator('textarea')).toHaveValue(raw);
    await page.click(peer('peer-b'));
    await expect(backup).toBeHidden();
    await expect(backup.locator('textarea')).toHaveValue('');
    await page.click(peer('peer-a'));
    await expect(page.locator(input)).toHaveValue('newer draft');
    await backup.locator('summary').click();
    await expect(backup.locator('textarea')).toHaveValue(raw);
    await backup.locator('button').click();
    await expect(backup).toBeHidden();
    expect(await page.inputValue(input)).toBe('newer draft');
  });

  test(mode + ': switching while preparing the message does not redirect it or draw it in the other thread', async ({page}) => {
    await mount(page, mode);
    await page.click(peer('peer-a'));
    await page.fill(input, raw);
    await page.evaluate(solo => {
      const wait = () => new Promise(resolve => { window.resumePreparation = () => resolve({}); });
      if (solo) convKey = wait;
      else chConvKey = wait;
    }, solo);
    await page.click(button);
    await page.click(peer('peer-b'));
    await page.fill(input,'B text');
    await page.evaluate(() => resumePreparation());
    await page.waitForFunction(() => pendingSends.length === 1);
    expect(await page.evaluate(() => pendingSends[0].body.to)).toBe('peer-a');
    await finish(page, 'sent');
    expect(await page.evaluate(() => recorded)).toEqual([['peer-a',raw.trim()]]);
    expect(await page.inputValue(input)).toBe('B text');
    await expect(page.locator(solo ? '#msgs' : '#chMsgs')).not.toContainText(raw.trim());
  });

  test(mode + ': compact back-and-reopen preserves a failed original within its thread', async ({page}) => {
    await page.setViewportSize({width:390,height:844});
    await begin(page);
    await page.click(solo ? '#backBtn' : '#ch-back');
    await finish(page, 'offline');
    await page.click(peer('peer-a'));
    await expect(page.locator(input)).toHaveValue(raw);
  });
}

test('embedded: switching route while A is pending must not let a new empty composer discard A', async ({page}) => {
  await mount(page,'embedded');
  await page.click('[data-peer="peer-a"]');
  await page.fill('#chInput','A text');
  await page.click('#chSend');
  await page.waitForFunction(() => pendingSends.length === 1);
  await page.evaluate(async () => {
    S._chatStop();
    await Views.chat(document.getElementById('view'),'');
    pendingSends[0].reject(Error('offline'));
  });
  await page.click('[data-peer="peer-b"]');
  await page.click('[data-peer="peer-a"]');
  await expect(page.locator('#chInput')).toHaveValue('A text',{timeout:1500});
});
