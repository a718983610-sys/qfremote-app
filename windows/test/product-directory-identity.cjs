'use strict';
const vm = require('node:vm');
const assert = require('node:assert/strict');

module.exports = async function exercise(src, ok) {
  const section = (from, to) => {
    const a = src.indexOf(from), b = src.indexOf(to, a + 1);
    assert.ok(a >= 0 && b > a, from);
    return src.slice(a, b);
  };
  const origin = 'https://app.qfremote.top';
  const context = {
    document: { documentElement: { getAttribute: () => null }, visibilityState: 'visible' },
    location: new URL(origin), URL, TextDecoder, Uint8Array,
  };
  vm.runInNewContext(section('const QF_PRODUCT_DIRECTORY_PATH', 'async function qfReadNativeView('), context);
  const device = (id, online = true) => ({id, name:'Shared name', platform:'Windows', online, busy:false});
  const page = devices => ({ok:true, schema:'qfr.product-session.v1', devices, nextAfter:null});
  const a = device('pc-01'), b = device('pc-02');
  const parse = (devices, cursor = null) => context.qfParseProductPage(page(devices), cursor);
  ok('different_ids_same_name', parse([a,b])?.devices[1].id === b.id);
  ok('duplicate_id', !parse([a,a]));
  ok('stale_cursor', !parse([a],a.id));
  ok('malformed_state', !parse([device('pc-03','true')]));
  ok('untrusted_device_selector', !parse([device('node//injected')]));
  const replies = [];
  const request = (status, code, extra = {}) => {
    context.fetch = async (url, opts) => {
      replies.push({url, opts});
      const response = new Response(JSON.stringify({ok:false, code}), {
        status, headers: {'content-type':'application/json','cache-control':'no-store'},
      });
      return {url, status, headers:response.headers, body:response.body, ...extra};
    };
  };
  const query = (selector = a.id, signal = new AbortController().signal) =>
    context.qfPostProduct('session',selector,signal);
  for (const [status,code,kind] of [
    [401,'UNAUTHENTICATED','unauthenticated'], [403,'ACCESS_DENIED','denied'],
    [503,'QFCORE_SESSION_UNAVAILABLE','session-unready'], [200,'ACCESS_DENIED','unavailable'],
  ]) {
    request(status,code);
    ok('server_status_'+status, (await query()).kind === kind);
  }
  const {url,opts} = replies[0];
  ok('same_origin_device_id_only', url === origin+'/license/api/qfcore/session' &&
    opts.credentials === 'same-origin' && opts.redirect === 'error' && opts.cache === 'no-store' &&
    opts.body === JSON.stringify({deviceId:a.id}));
  const count = replies.length;
  ok('no_request_after_abort_or_for_name', (await query(a.name)).kind === 'unavailable' &&
    (await query(b.id,AbortSignal.abort())).kind === 'unavailable' && replies.length === count);
  request(403,'ACCESS_DENIED',{redirected:true});
  ok('no_foreign_answer', (await query()).kind === 'unavailable');
  const late = new AbortController();
  context.fetch = async () => { late.abort(); return {status:200,url}; };
  ok('abort_during_fetch', (await query(b.id,late.signal)).kind === 'unavailable');
  const code = section('  function maybeResumeSameDevice(', '  function finish(op, result)');
  const resume = (entries, current, visible, after=null, userStopped=false) => {
    const events=[];
    const env = {
      document:{visibilityState:visible?'visible':'hidden'},
      alive:()=>current, resumeAfterDirectory:!userStopped, heldResumeAttempts:0, pending:null,
      heldResume:{id:b.id,after:null,proof:'proof',trigger:1}, devices:new Map(entries.map(d=>[d.id,d])),
      dropResume:()=>events.push('stop'), waitForOriginalDevice:t=>events.push('wait:'+t.id),
      showResumeStop:()=>events.push('paused'), startView:(id,proof)=>events.push('open:'+id+':'+proof),
      message:()=>{},
    };
    vm.runInNewContext(code,env);
    env.maybeResumeSameDevice({kind:'directory',selector:after},{kind:'page'});
    return events.join(',');
  };
  ok('only_original_id_and_continuity', resume([a,b],true,true)==='open:pc-02:proof');
  ok('no_same_name_substitution', resume([a],true,true)==='stop');
  ok('stop_on_account_change', resume([a,b],false,true)==='stop');
  ok('stop_on_page_change', resume([a,b],true,true,'pc-00')==='stop');
  ok('original_offline', resume([a,device(b.id,false)],true,true)==='wait:pc-02');
  ok('pause_hidden', resume([a,b],true,false)==='paused');
  ok('manual_stop_wins', resume([a,b],true,true,null,true)==='');
};
