'use strict';

// One account generation owns the pending host epoch. A successful login
// notice means PENDING. Only the matching signed ticket can make it ACTIVE.
function createBindingSession(deps) {
  const {
    currentAccount, currentGeneration, resolveDevice, beginLogin, rebind, send, bareId,
    onActive, onStop, onState = () => {},
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    schedule = (fn,ms) => setTimeout(fn,ms), unschedule = clearTimeout,
  } = deps;
  let session = null;
  let local = Promise.resolve();

  function current(ctx) {
    return session === ctx && !ctx.controller.signal.aborted &&
      ctx.generation === currentGeneration() && currentAccount() === ctx.account;
  }
  function setState(ctx, phase, reason = '') {
    ctx.phase = phase;
    ctx.reason = reason;
    onState(phase, reason);
  }
  function clearRetry(ctx) {
    if (ctx.timer != null) unschedule(ctx.timer);
    ctx.timer = null;
  }
  // Serialize only local identity changes. A hanging HTTP call cannot hold
  // up logout. A queued command checks its generation again before execution.
  function enqueue(ctx, message, timeout = 10000) {
    const run = local.then(() => ctx && !current(ctx)
      ? {ok:false, reason:'identity-changed'} : send(message,timeout));
    local = run.catch(() => {});
    return run;
  }
  const cancelled = () => ({ok:false,reason:'identity-changed'});
  function stop(account, notify = true) {
    const previous = session;
    session = null;
    if (previous) {
      clearRetry(previous);
      previous.controller.abort();
      onStop(previous);
    }
    const owner = previous?.account || account;
    if (!notify || !owner) return Promise.resolve({ok:true,skipped:true});
    return enqueue(null,{cmd:'session.logout',account_id:owner});
  }
  function fail(ctx, reason, transient = false) {
    if (!current(ctx)) return cancelled();
    if (transient) {
      setState(ctx,'waiting',reason);
      const ms = Math.min(30000, 1500 * 2 ** Math.min(ctx.failures++,5));
      clearRetry(ctx);
      ctx.timer = schedule(() => {
        ctx.timer = null;
        if (current(ctx)) void login(ctx.account);
      },ms);
      ctx.timer?.unref?.();
    } else {
      setState(ctx,'rejected',reason);
      onStop(ctx);
    }
    return {ok:false, reason, retryable:transient};
  }
  async function attempt(ctx) {
    const valid = () => current(ctx);
    const dispatch = (obj,ms) => enqueue(ctx,obj,ms);
    if (!ctx.epoch) {
      setState(ctx,'resolving');
      let id;
      for (const delay of [0,350,1000,3000,6000]) {
        if (delay) await sleep(delay);
        if (!valid()) return cancelled();
        try { id = await resolveDevice(); } catch (_) { id = null; }
        if (!valid()) return cancelled();
        if (typeof id === 'string' && bareId(id).trim()) break;
        id = null;
      }
      if (!id) return fail(ctx,'device-unresolved',true);
      if (ctx.device && bareId(ctx.device)!==bareId(id)) return fail(ctx,'device-changed');
      ctx.device=id;
      setState(ctx,'notifying');
      const outcome = await beginLogin(ctx,dispatch,valid);
      if (!valid()) return cancelled();
      if (!outcome?.accepted) return fail(ctx,outcome?.reason || 'login-rejected',outcome?.retryable===true);
      const epoch = outcome.result?.binding_epoch;
      if (!['number','string'].includes(typeof epoch) || !Number.isSafeInteger(Number(epoch)) || Number(epoch)<=0) {
        return fail(ctx,'missing-binding-epoch');
      }
      ctx.epoch = Number(epoch);
    }
    setState(ctx,'confirming');
    let response;
    for (const delay of [0,350,1000,3000]) {
      if (delay) await sleep(delay);
      if (!valid()) return cancelled();
      try { response = await rebind(ctx,ctx.controller.signal); }
      catch (_) { response = null; }
      if (!valid()) return cancelled();
      const status = response?.status || 0;
      if (status && status < 500 && status !== 408 && status !== 429) break;
    }
    const status = response?.status || 0;
    if (!status || status >= 500 || status === 408 || status === 429) {
      return fail(ctx,'registration-unavailable',true);
    }
    const ticket = response?.json?.ticket;
    if (status !== 200 || !ticket || ticket.account_id !== ctx.account ||
        typeof ticket.device_id !== 'string' || bareId(ticket.device_id) !== bareId(ctx.device) ||
        ticket.binding_epoch !== ctx.epoch) return fail(ctx,'binding-unconfirmed');

    const snap = response.json.revocations;
    const generation = snap?.generation ?? response.json.revocation_generation;
    if (!Array.isArray(snap?.revoked_key_ids) || !snap.revoked_key_ids.every(id=>typeof id==='string' && id) ||
        !Number.isSafeInteger(generation) || generation<0 ||
        typeof snap.sync_signature !== 'string' || !snap.sync_signature) {
      return fail(ctx,'revocation-snapshot-invalid');
    }
    const synced = await dispatch({cmd:'keys.sync-revoked',key_ids:snap.revoked_key_ids,
      generation,sync_signature:snap.sync_signature});
    if (!valid()) return cancelled();
    if (synced?.ok !== true) return fail(ctx,'binding-unconfirmed');
    const confirmed = await dispatch({...ticket,cmd:'binding.confirm'});
    if (!valid()) return cancelled();
    if (confirmed?.ok !== true || confirmed.result?.binding_state !== 'ACTIVE' ||
        Number(confirmed.result.binding_epoch) !== ctx.epoch) return fail(ctx,'binding-unconfirmed');
    setState(ctx,'active');
    onActive(ctx,valid);
    return {ok:true,bound:true};
  }
  async function login(account) {
    if (!account || account!==currentAccount()) return cancelled();
    if (session && !current(session)) void stop().catch(()=>{});
    if (!session) session = {
      account, generation:currentGeneration(), controller:new AbortController(),
      device:null, epoch:null, timer:null, failures:0, running:false, phase:'new',
    };
    const ctx = session;
    if (ctx.running) return {ok:false,reason:'already-in-flight'};
    if (ctx.phase==='active') return {ok:false,reason:'skip',bound:true};
    if (ctx.phase==='rejected') return {ok:false,reason:ctx.reason,retryable:false};
    clearRetry(ctx);
    ctx.running=true;
    try { return await attempt(ctx); }
    catch (_) { return fail(ctx,'unknown-outcome'); }
    finally { ctx.running=false; }
  }
  return {login, stop, phase:()=>session?.phase || 'idle'};
}

module.exports = {createBindingSession};
