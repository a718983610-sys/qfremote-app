// Load the shipping Web runtime, then exercise its existing collector with local fixtures.
import {test, expect} from '@playwright/test';

test('the shipped probe preserves only actual numeric decoder and queue evidence', async ({page}) => {
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  await page.goto(new URL('../index.html', import.meta.url).href);
  await page.waitForSelector('.authwrap');
  const probes = await page.evaluate(async () => {
    const probes = [];
    for (const sample of [
      {decodeLagMs:null,serverQueueBytes:''},
      {decodeLagMs:false,serverQueueBytes:-1},
      {decodeLagMs:0,serverQueueBytes:0},
      {decodeLagMs:17.125,serverQueueBytes:2048},
    ]) {
      const probe = QFQualityProbe({
        sessionId:'local-metrics-fixture',
        collect:() => sample,
        fetchFn:async (path, request) => {
          if (path !== '/license/api/session/probe') throw Error('unexpected fixture path');
          probes.push(JSON.parse(request.body).probe);
          return new Response(JSON.stringify({ok:true,tier:'balanced',decision:{decision:null}}));
        },
      });
      await probe.sendOnce();
    }
    return probes;
  });
  expect(probes).toEqual([
    {lossSamples:0}, {lossSamples:0},
    {lossSamples:0,decodeLagMs:0,serverQueueBytes:0},
    {lossSamples:0,decodeLagMs:17.125,serverQueueBytes:2048},
  ]);
});
