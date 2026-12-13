import test from 'node:test';
import assert from 'node:assert/strict';
import { loadApp, deferred } from './load-app.mjs';

test('expiration clears profile and stacked dialog state; a previous user badge response cannot restore the count', async () => {
  const ctx = loadApp();
  const req = deferred(); ctx.pending = req.promise;
  ctx.run(`S.auth = 'in'; S.user = 'A'; MyProfile = S.profile = {name:'A'}; friendReqCount = 3;
    QFHooks.closeAllModals = closeAllModals; BanLock.paint = () => {};
    api = () => pending; QFHooks.isRestrictedEntry = () => false;`);
  const flight = ctx.run('refreshFriendBadge(true)');
  ctx.run(`_modalStack.push({id:100,mask:{parentNode:null},trigger:null});
    BanLock.toExpired('died'); S.auth='in'; S.user='B';`);
  req.resolve({status:200,json:{requestsIn:[1,2]}});
  await flight;
  assert.equal(ctx.run('MyProfile'), null);
  assert.equal(ctx.run('S.profile'), null);
  assert.equal(ctx.run('_modalStack.length'), 0);
  assert.equal(ctx.run('friendReqCount'), -1);
});
