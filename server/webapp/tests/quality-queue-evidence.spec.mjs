// Actual Web session probe entry, without connecting a device or contacting a server.
import { test, expect } from '@playwright/test';

test('the Web session does not report an unobserved renderer queue', async ({page}) => {
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(new URL('../index.html', import.meta.url).href);
  await page.waitForSelector('.authwrap');
  const calls = await page.evaluate(async () => {
    document.getElementById('authRoot').hidden = true;
    document.getElementById('shellRoot').hidden = false;
    const view = document.getElementById('view');
    view.classList.add('view-session');
    await Views.session(view, '');
    if (Sess.maskCode !== 'NOT_FOUND') throw Error('fixture must not resolve a device');
    Sess.state = 'connected';
    Sess.resumeId = 'queue-fixture';
    const probes = [];
    window.fetch = async (url, request) => {
      if (url !== '/license/api/session/probe')
        return new Response(JSON.stringify({ok:false,code:'POLICY_OFF'}));
      probes.push({method:request.method, credentials:request.credentials, body:JSON.parse(request.body)});
      return new Response(JSON.stringify({ok:true,tier:'balanced',decision:{decision:null}}));
    };
    sessStartL5Clients(view);
    await Sess.qualityCtl.sendOnce();
    sessStopL5Clients();
    return probes;
  });
  expect(calls).toHaveLength(2);
  for (const {method, credentials, body} of calls) {
    expect([method, credentials]).toEqual(['POST','include']);
    expect(body.sessionId).toBe('queue-fixture');
    expect(body.tier).toBe('balanced');
    expect(body.probe).not.toHaveProperty('pendingFrames');
    expect(body.probe).toHaveProperty('lossSamples');
  }
});
