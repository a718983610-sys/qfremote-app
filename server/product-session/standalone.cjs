'use strict';

const http = require('node:http');
const https = require('node:https');
const { createProductGateway } = require('./gateway.cjs');
const { createProductNativeGateway, NATIVE_PATH } = require('./native-gateway.cjs');

const { createFeedback, loadFeedbackCredential, PATH: FEEDBACK_PATH } = require('./feedback.cjs');
const ROOT = '/license/api/qfcore';
function send(res, status, code) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store, private',
    'x-content-type-options': 'nosniff'
  });
  res.end(JSON.stringify({ ok: status === 200, code }));
}

// Only trusted application code can compose the existing read-only gateways.
// CLI mode never reads authority, secrets, provider paths or network addresses from the environment.
function createStandalone({ web, native, accounts, accountHttp, tls, feedback, feedbackCredential, inbox } = {}) {
  if(feedbackCredential!==undefined){
    if(feedback!==undefined||!feedbackCredential||
       (!tls&&typeof feedbackCredential.verifyPeer!=='function'))throw Error('FEEDBACK_TRUSTED_TRANSPORT_REQUIRED');
    feedback=loadFeedbackCredential(feedbackCredential.file,{
      verifyPeer:feedbackCredential.verifyPeer,inspectAttachment:feedbackCredential.inspectAttachment,
    });
  }
  if (accountHttp && (!tls||typeof accountHttp!=='function')) throw Error('ACCOUNT_TLS_REQUIRED');
  if (web && typeof web.readSessionByHash !== 'function') throw Error('WEB_SESSION_SOURCE_REQUIRED');
  if (native && !tls) throw Error('NATIVE_TLS_REQUIRED');
  if (accounts && (!native || !tls || accounts.readNativeSession !== native.readNativeSession)) throw Error("ACCOUNT_GATEWAY_MISMATCH");
  const webGateway = web && createProductGateway(web.options, web.readSessionByHash);
  const nativeGateway = native && createProductNativeGateway(native);
  if ((web && !webGateway) || (native && !nativeGateway)) throw Error('GATEWAY_CONFIGURATION_REFUSED');
  // A trusted mailbox reader must have matched the canary and must confirm
  // every customer receipt. Relay acceptance alone never opens the public UI.
  const confirmed = () => !!feedback && typeof inbox?.confirm==='function' &&
    typeof inbox?.verifiedFor==='function' && inbox.verifiedFor(feedback.origin)===true;
  const feedbackIngress = feedback && createFeedback({...feedback,
    confirmInbox:(id,signal)=>confirmed()?inbox.confirm(id,signal):null});
  async function handler(req, res) {
    try {
      const pathname = (req.url || '').split('?')[0];
      if (accountHttp && pathname.startsWith('/license/api/account/v3/')) return await accountHttp(req,res);
      if (accounts && pathname.startsWith(ROOT + "/account/v1/")) return await accounts.handle(req,res);
      if(req.method==='GET' && req.url===FEEDBACK_PATH+'/status'){
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
        return res.end(JSON.stringify({inboxVerified:confirmed()}));
      }
      if (pathname === FEEDBACK_PATH) return feedbackIngress && confirmed() ? await feedbackIngress(req, res) : send(res, 503, 'FEEDBACK_NOT_CONFIGURED');
      // This standalone does not own browser sign-in, even when the Web
      // directory gateway is configured. A missing account handler is not logout.
      if (req.method === 'GET' && pathname === '/license/api/me') {
        return send(res, 503, 'WEB_LOGIN_UNAVAILABLE');
      }
      if (req.method === 'GET' && pathname === '/health') return send(res, 200, 'LIVE');
      // A configured gateway alone is not proof of a valid live authority or device.
      if (req.method === 'GET' && pathname === '/ready') {
        return send(res, 503, webGateway || nativeGateway ? 'AUTHORITY_NOT_VERIFIED' : 'AUTHORITY_NOT_CONFIGURED');
      }
      if (pathname === ROOT + '/native' || pathname.startsWith(ROOT + '/native/')) {
        if (pathname !== NATIVE_PATH) return send(res, 404, 'NOT_FOUND');
        return nativeGateway ? await nativeGateway.handle(req, res) : send(res, 503, 'NATIVE_AUTHORITY_UNAVAILABLE');
      }
      if (pathname === ROOT || pathname.startsWith(ROOT + '/')) {
        return webGateway ? await webGateway.handle(req, res) : send(res, 503, 'QFCORE_UNAVAILABLE');
      }
      return send(res, 404, 'NOT_FOUND');
    } catch {
      if (res.headersSent) return res.destroy();
      return send(res, 503, 'QFCORE_UNAVAILABLE');
    }
  }
  const options = { headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 8192 };
  return tls ? https.createServer({ ...tls, ...options }, handler) : http.createServer(options, handler);
}

if (require.main === module) {
  const value = process.env.QFPRODUCT_PORT ?? '8449';
  if (!/^(0|[1-9][0-9]{0,4})$/.test(value) || Number(value) > 65535) {
    console.error('QFPRODUCT_PORT_INVALID');
    process.exitCode = 1;
  } else {
    const server = createStandalone();
    server.once('error', error => {
      console.error('QFPRODUCT_START_FAILED', error.code || 'UNKNOWN');
      process.exitCode = 1;
    });
    server.listen(Number(value), '127.0.0.1', () => {
      console.log('QFPRODUCT_LISTEN 127.0.0.1:' + server.address().port);
    });
    const stop = () => {
      const timer = setTimeout(() => server.closeAllConnections(), 1500);
      timer.unref();
      server.close();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
}
module.exports = { createStandalone };
