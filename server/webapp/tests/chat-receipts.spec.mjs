// Mount the active #chat view and the archived standalone page without a real login or external I/O.
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const origin = 'http://127.0.0.1:18777';

async function mount(page, solo) {
  await page.routeWebSocket('**/*', s => s.close());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (p === '/chat' || p === '/chat/chat-client.js')
      return route.fulfill({path:fileURLToPath(new URL('../friends/chat/' + (p === '/chat' ? 'chat.html' : 'chat-client.js'), root))});
    if (p.startsWith('/chat/') && p.endsWith('.js'))
      return route.fulfill({contentType:'text/javascript', body: p === '/chat/crypto-core.js' ?
        'window.QFChatCrypto={ready:async()=>{}};' : ''});
    if (!/^\/(?:[\w.-]+\.(?:js|mjs|css|html|ico)|locales\/[\w.-]+\.json)$/.test(p)) return route.abort();
    return route.fulfill({path:fileURLToPath(new URL(p.slice(1),root))});
  });
  await page.goto(origin + (solo ? '/chat' : '/index.html'));
  await page.waitForSelector(solo ? '#loginView' : '.authwrap');
  await page.evaluate(async solo => {
    const peers = [{name:'alice',type:'user'}, {name:'bob',type:'user'}, {name:'qf-support',type:'system'}];
    const fixture = window.fixture = { reads:[], sends:[], snapshots:[], poll:{ok:true,events:[],read:{}} };
    window.QFChatCrypto = Object.assign(window.QFChatCrypto || {}, {
      sealMessage: () => ({nonce:'test',cipher:'test'}), sealVault: () => ({nonce:'test',cipher:'test'}),
      openVault: (_, nonce, cipher) => cipher, openMessage: (_, nonce, cipher) => cipher
    });
    const apiStub = async (path, body) => {
      if (path === '/chat/api/friends') return {ok:true,peers};
      if (path === '/chat/api/conversations') return {ok:true,conversations:structuredClone(fixture.snapshots)};
      if (path === '/chat/api/send') return new Promise((resolve,reject) => fixture.sends.push({body,resolve,reject}));
      if (path === '/chat/api/read') return new Promise((resolve,reject) => fixture.reads.push({body,resolve,reject}));
      if (path.startsWith('/chat/api/poll?')) return fixture.poll;
      if (path.startsWith('/chat/api/catchup?')) return fixture.catchup;
      if (path === '/chat/api/vault' && fixture.unsaved) throw Error('fixture offline');
      return {ok:true};
    };
    if (solo) {
      Object.assign(state, {user:'fixture',token:'test',locked:false,historyLoaded:true});
      api = async (method,path,body) => apiStub(path,body);
      convKey = async () => ({});
      show('friendsView');
      await renderFriends();
    } else {
      document.getElementById('authRoot').hidden = true;
      document.getElementById('shellRoot').hidden = false;
      Object.assign(S,{auth:'in',user:'fixture',route:{name:'chat'},license:{ok:true,username:'fixture',hasKey:true,webEnabled:true,decision:{allow:true,code:'OK'}}});
      checkSession = async () => true;
      chBootChat = async () => { CH.locked=false; CH.historyLoaded=true; };
      chConvKey = async () => ({});
      chatApi = async (path, opts) => ({status:200,ok:true,json:await apiStub(path,opts?.json)});
      await Views.chat(document.getElementById('view'), '');
    }
    fixture.model = solo ? state : CH;
    fixture.meta = solo ? renderFriends : chRefreshMeta;
    fixture.pollNow = solo ? pollOnce : chPollOnce;
    fixture.paint = solo ? renderMessages : chRenderMessages;
    fixture.readNow = solo ? markRead : chMarkRead;
    fixture.flush = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
    fixture.incoming = (id,seq,text='新消息') => ({id,seq,with:'alice',dir:'in',at:seq,text});
    fixture.response = (i, seq) => {
      const q = fixture.sends[i];
      q.resolve({ok:true,id:'id'+seq,seq,at:seq,clientMessageId:q.body.clientMessageId});
    };
  },solo);
}

for (const solo of [false,true]) {
  const mode = solo ? 'standalone compatibility' : '#chat';
  const peer = name => solo ? '[data-with="'+name+'"]' : '[data-peer="'+name+'"]';
  const badge = name => peer(name) + (solo ? ' .udot' : ' .cht-badge');
  const input = solo ? '#msgInput' : '#chInput';
  const button = solo ? '#sendBtn' : '#chSend';
  const status = solo ? '#readState' : '#chRead';
  const messages = solo ? '#msgs' : '#chMsgs';
  test(mode + ': pending is peer-local, failed delivery retries only the original ID, ACK is not a read', async ({page}) => {
    await mount(page,solo);
    await page.click(peer('alice'));
    await page.fill(input,'  原稿  ');
    await page.click(button);
    await expect(page.locator(status)).toHaveText('发送中…');
    await expect(page.locator(status)).toHaveAttribute('role','status');
    await expect(page.locator(button)).toHaveAttribute('aria-busy','true');
    await page.click(peer('bob'));
    await expect(page.locator(status)).toBeEmpty();
    await page.evaluate(() => fixture.sends[0].reject(Error('network')));
    await page.click(peer('alice'));
    await expect(page.locator(status)).toContainText('未确认');
    await expect(page.locator(input)).toHaveValue('  原稿  ');
    await page.click(button);
    await page.waitForFunction(() => fixture.sends.length === 2);
    expect(await page.evaluate(() => new Set(fixture.sends.map(s => s.body.clientMessageId)).size)).toBe(1);
    await page.evaluate(() => fixture.response(1,17));
    await expect(page.locator(button)).toHaveAttribute('aria-busy','false');
    await expect(page.locator(status)).toHaveText('已发送');
    await expect(page.locator('[data-chat-seq="17"]')).toHaveText('已发送');
    expect(await page.evaluate(() => fixture.model.lastEventSeq)).toBe(0);
    await page.evaluate(async () => {
      fixture.snapshots=[{with:'alice',lastSeq:17,lastIncomingSeq:0,myRead:0,peerRead:0,unreadCount:0}];
      await fixture.meta();
      fixture.poll.read={'["alice","fixture"]':{'alice':16},'["bob","fixture"]':{'bob':1000}};
      await fixture.pollNow();
    });
    await expect(page.locator(status)).toHaveText('已发送');
    await page.evaluate(async () => { fixture.poll.read['["alice","fixture"]'].alice=17; await fixture.pollNow(); });
    await expect(page.locator(status)).toHaveText('对方已读');
    await expect(page.locator('[data-chat-seq="17"]')).toHaveText('对方已读');
    expect(await page.evaluate(() => fixture.reads.length)).toBe(0);
  });
  test(mode + ': lost ACK settles only against the original decrypted echo without sending or erasing newer text', async ({page}) => {
    await mount(page,solo); await page.click(peer('alice'));
    await page.fill(input,'  原稿  '); await page.click(button);
    await page.waitForFunction(() => fixture.sends.length === 1);
    await page.evaluate(() => fixture.sends[0].reject(Error('network')));
    await expect(page.locator(status)).toContainText('未确认');
    await page.fill(input,'保留的新稿');
    await page.evaluate(async () => {
      const clientMessageId=fixture.sends[0].body.clientMessageId;
      fixture.echo=(seq,override={})=>({type:'msg',seq,msg:{id:'e'+seq,from:'fixture',to:'alice',at:seq,seq,
        edited:false,clientMessageId,nonce:'test',cipher:'原稿',...override}});
      fixture.poll.events=[fixture.echo(11,{cipher:'其他'}),fixture.echo(12,{to:'bob'}),
        fixture.echo(13,{clientMessageId:'different'}),fixture.echo(14,{edited:true}),fixture.echo(15,{seq:16})];
      await fixture.pollNow();
    });
    await expect(page.locator(status)).toContainText('未确认');
    await page.evaluate(async () => { fixture.poll.events=[fixture.echo(17)]; await fixture.pollNow(); });
    await expect(page.locator(status)).toHaveText('已发送');
    await expect(page.locator(input)).toHaveValue('保留的新稿');
    expect(await page.evaluate(() => [fixture.sends.length,fixture.model.delivery.get('alice').seq])).toEqual([1,17]);
  });
  test(mode + ': catch-up echo ahead of lost HTTP reply settles the original draft once', async ({page}) => {
    await mount(page,solo); await page.click(peer('alice'));
    await page.fill(input,'  补齐消息  '); await page.click(button);
    await page.waitForFunction(() => fixture.sends.length === 1);
    await page.evaluate(async () => {
      const first=fixture.sends[0];
      fixture.catchup={ok:true,messages:[{id:'echo28',from:'fixture',to:'alice',at:28,seq:28,edited:false,
        clientMessageId:first.body.clientMessageId,nonce:'test',cipher:'补齐消息'}]};
      fixture.poll={ok:true,gap:true,events:[],maxSeq:28,read:{}};
      await fixture.pollNow();
      first.reject(Error('network'));
    });
    await expect(page.locator(status)).toHaveText('已发送');
    await expect(page.locator(input)).toHaveValue('');
    expect(await page.evaluate(() => fixture.sends.length)).toBe(1);
  });
  test(mode + ': explicit refusal and storage outage are distinct; edited draft gets a fresh ID', async ({page}) => {
    await mount(page,solo); await page.click(peer('alice'));
    await page.fill(input,'内容'); await page.click(button);
    await page.evaluate(() => fixture.sends[0].reject(Object.assign(Error('rejected'),{rejected:true})));
    await expect(page.locator(status)).toContainText('未发出');
    await expect(page.locator(input)).toHaveValue('内容');
    await page.fill(input,'新内容'); await page.click(button);
    await page.waitForFunction(() => fixture.sends.length === 2);
    expect(await page.evaluate(() => new Set(fixture.sends.map(s => s.body.clientMessageId)).size)).toBe(2);
    await page.evaluate(() => { fixture.unsaved=true; fixture.response(1,21); });
    await expect(page.locator(status)).toHaveText('已发送，记录未同步');
    await expect(page.locator(input)).toHaveValue('');
    await expect(page.locator(messages)).toContainText('新内容');
  });
  test(mode + ': missing/malformed counts never create badges; only a matching read ACK clears the current peer', async ({page}) => {
    await mount(page,solo);
    await page.evaluate(async () => {
      fixture.snapshots=[{with:'alice',lastSeq:450,count:21,myRead:0},{with:'bob',unreadCount:'2',lastSeq:99,myRead:0}];
      await fixture.meta(); await fixture.flush();
    });
    await expect(page.locator(badge('alice'))).toHaveCount(0);
    await expect(page.locator(badge('bob'))).toHaveCount(0);
    await expect(page.locator(solo ? '#metaStatus' : '#chMetaStatus')).toContainText('未读数暂不可用');
    await page.evaluate(async () => {
      fixture.model.history.m2=fixture.incoming('m2',17);
      fixture.snapshots=[{with:'alice',unreadCount:2,lastIncomingSeq:17,myRead:0,lastSeq:450},
        {with:'bob',unreadCount:120,lastIncomingSeq:999,myRead:0}];
      await fixture.meta();
    });
    await expect(page.locator(badge('alice'))).toHaveText('2');
    await expect(page.locator(badge('bob'))).toHaveText('99+');
    await expect(page.locator(solo ? '#metaStatus' : '#chMetaStatus')).toBeEmpty();
    await expect(page.locator(badge('bob'))).toHaveAttribute('aria-label','120 条未读消息');
    await page.click(peer('alice')); await page.evaluate(() => fixture.flush());
    expect(await page.evaluate(() => fixture.reads.length)).toBe(0);
    await expect(page.locator(badge('alice'))).toHaveText('2');
    await page.evaluate(async () => {
      fixture.model.history.m1=fixture.incoming('m1',5); fixture.paint();
      await fixture.flush(); fixture.readNow(); fixture.readNow();
    });
    await page.waitForFunction(() => fixture.reads.length>0);
    expect(await page.evaluate(() => fixture.reads.map(r => r.body))).toEqual([{with:'alice',seq:17,msgId:'m2'}]);
    await page.evaluate(async () => { fixture.reads[0].resolve({ok:true,with:'bob',readSeq:17}); await fixture.flush(); });
    await expect(page.locator(badge('alice'))).toHaveText('2');
    await page.evaluate(() => { fixture.readNow(); });
    await page.waitForFunction(() => fixture.reads.length===2);
    await page.evaluate(() => fixture.reads[1].resolve({ok:true,with:'alice',readSeq:17}));
    await expect(page.locator(badge('alice'))).toHaveCount(0);
    await expect(page.locator(badge('bob'))).toHaveText('99+');
    await page.evaluate(async () => { await fixture.meta(); await fixture.flush(); }); // stale list after successful ACK
    await expect(page.locator(badge('alice'))).toHaveCount(0);
    expect(await page.evaluate(() => fixture.reads.length)).toBe(2);
  });
  test(mode + ': hidden, scrolled away or obscured thread cannot advance read; viewport return rechecks', async ({page}) => {
    await mount(page,solo);
    await page.evaluate(async () => {
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});
      for(let i=1;i<=24;i++) fixture.model.history['m'+i]=fixture.incoming('m'+i,i);
      fixture.model.lastEventSeq=600;
      fixture.snapshots=[{with:'alice',unreadCount:1,myRead:23,lastIncomingSeq:24,lastSeq:224}];
      await fixture.meta();
    });
    await page.click(peer('alice'));
    await page.evaluate(async messages => {
      await fixture.flush();
      document.querySelector(messages).scrollTop=0;
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      await fixture.flush();
    },messages);
    expect(await page.evaluate(() => fixture.reads.length)).toBe(0);
    await page.evaluate(async messages => {
      const cover = document.createElement('div');
      cover.id='cover'; cover.style.cssText='position:fixed;inset:0;z-index:999999'; document.body.appendChild(cover);
      const box=document.querySelector(messages); box.scrollTop=box.scrollHeight;
      await fixture.flush(); await fixture.readNow();
    },messages);
    expect(await page.evaluate(() => fixture.reads.length)).toBe(0);
    await page.evaluate(() => { document.querySelector('#cover').remove(); window.dispatchEvent(new Event('focus')); });
    await page.waitForFunction(() => fixture.reads.length>0);
    expect(await page.evaluate(() => fixture.reads[0].body)).toEqual({with:'alice',msgId:'m24',seq:24});
  });
  test(mode + ': late read receipt cannot hide a newer message in another conversation', async ({page}) => {
    await mount(page,solo);
    await page.evaluate(async () => {
      fixture.model.history.old=fixture.incoming('old',15);
      fixture.snapshots=[{with:'alice',unreadCount:1,myRead:0,lastIncomingSeq:15}]; await fixture.meta();
    });
    await page.click(peer('alice'));
    await page.waitForFunction(() => fixture.reads.length>0);
    await page.click(peer('bob'));
    await page.evaluate(async () => {
      fixture.snapshots=[{with:'alice',unreadCount:1,myRead:15,lastIncomingSeq:16}];
      await fixture.meta(); fixture.reads[0].resolve({ok:true,with:'alice',readSeq:15}); await fixture.flush();
    });
    await expect(page.locator(badge('alice'))).toHaveText('1');
    await expect(page.locator(status)).toBeEmpty();
    expect(await page.evaluate(() => fixture.reads.length)).toBe(1);
  });
}

test('#chat: an older account’s in-flight ACK never changes the next account’s status or history', async ({page}) => {
  await mount(page,false);
  await page.click('[data-peer="alice"]'); await page.fill('#chInput','上一账号');
  await page.click('#chSend'); await page.waitForFunction(() => fixture.sends.length===1);
  await page.evaluate(async () => {
    S._chatStop(); chatResetAll(); S.sessGen++; S.user='fixture-next';
    S.license.username=S.user;
    await Views.chat(document.getElementById('view'),'');
    fixture.response(0,42); await fixture.flush();
  });
  await page.click('[data-peer="alice"]');
  await expect(page.locator('#chRead')).toBeEmpty();
  await expect(page.locator('#chInput')).toHaveValue('');
  await expect(page.locator('#chMsgs')).not.toContainText('上一账号');
  expect(await page.evaluate(()=>[CH.delivery.size,CH.reading.size,Object.keys(CH.history).length])).toEqual([0,0,0]);
});

for (const change of ['peer', 'owner', 'token']) {
  test('standalone: late delete receipt stays scoped after switching ' + change, async ({page}) => {
    await mount(page,true);
    await page.click('[data-with="alice"]');
    await page.evaluate(() => {
      const original=api;
      api=(method,path,body)=>path==='/chat/api/delete-conversation'
        ? new Promise(resolve=>{ fixture.deletion={body,resolve}; }) : original(method,path,body);
      for (const [peer,seq] of [['alice',41],['bob',42]]) {
        state.history[peer]={id:peer,with:peer,dir:'out',at:seq,seq,text:peer+' 消息'};
        state.delivery.set(peer,{id:peer,phase:'sent',seq});
        state.traces[convKeyOf(peer)]=[{msgId:'trace-'+peer,by:'fixture',at:10}];
      }
      renderMessages(); updateDelivery();
    });
    page.once('dialog', dialog=>dialog.accept());
    await page.click('#delConvBtn');
    await page.waitForFunction(()=>!!fixture.deletion);
    expect(await page.evaluate(()=>fixture.deletion.body)).toEqual({with:'alice'});
    if (change==='peer') await page.click('[data-with="bob"]');
    await page.fill('#msgInput','新草稿');
    const current=change==='peer'?'bob':'alice';
    await page.evaluate(async change=>{
      if (change==='owner') state.user='other-user';
      if (change==='token') state.token='replacement';
      fixture.dom=document.querySelector('#msgs').firstElementChild;
      fixture.deletion.resolve({ok:true,count:1});
      await fixture.flush();
    },change);
    await expect(page.locator('#msgs')).toContainText(current+' 消息');
    await expect(page.locator('#msgInput')).toHaveValue('新草稿');
    await expect(page.locator('#readState')).toHaveText('已发送');
    const peers=change==='peer'?['bob']:['alice','bob'];
    expect(await page.evaluate(()=>[Object.keys(state.history),Array.from(state.delivery.keys()),
      Object.keys(state.traces).length,document.querySelector('#msgs').firstElementChild===fixture.dom]))
      .toEqual([peers,peers,peers.length,true]);
  });
}
