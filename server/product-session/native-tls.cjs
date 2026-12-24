'use strict';

// A reverse proxy may re-encrypt to this loopback listener, retaining the
// official Host and stripping forwarded identity. Never synthesize TLS flags
// on the existing HTTP server or expose its administrative routes here.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const {LOGIN_PATH, MARKER_PATH} = require('./native-login-issuer.cjs');
const {NATIVE_PATH} = require('./native-wire.cjs');

function readFile(file, privateOnly) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file)!==file)
    throw Error('Absolute native TLS file path required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const st=fs.fstatSync(fd);
    if(!st.isFile() || st.size<1 || st.size>128*1024 || (st.mode & (privateOnly ? 0o077 : 0o022)))
      throw Error('Invalid native TLS file permissions or size');
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function createNativeTlsServer({keyFile,certFile},ext) {
  const cert=readFile(certFile,false),key=readFile(keyFile,true);
  try {
    const server=https.createServer({key,cert,minVersion:'TLSv1.2',maxHeaderSize:8192,
      requestTimeout:10_000,headersTimeout:8_000,handshakeTimeout:6_000},(req,res)=>{
      res.setHeader('Cache-Control','no-store, private');
      if(req.headersDistinct.host?.length!==1 || req.headers.host!=='app.qfremote.top' ||
        Object.keys(req.headers).some(k=>/^(?:cookie2?|origin|referer|forwarded|upgrade|x-forwarded-.*|sec-.*)$/i.test(k)))
        return res.writeHead(403).end();
      if((req.method==='GET'&&req.url===MARKER_PATH) ||
          (req.method==='POST'&&(req.url===LOGIN_PATH||req.url===NATIVE_PATH)))
        return ext.emit('request',req,res);
      res.writeHead(404).end();
    });
    server.setTimeout(25_000);
    return server;
  } finally {
    key.fill(0);
  }
}

function listenNativeTls(configFile,ext) {
  const config=JSON.parse(readFile(configFile,false).toString('utf8'));
  if(!Number.isInteger(config.port)||config.port<1024||config.port>65535)
    throw Error('Native TLS port must be explicit and unprivileged');
  return createNativeTlsServer(config,ext).listen(config.port,'127.0.0.1');
}

module.exports={createNativeTlsServer,listenNativeTls};
