'use strict';
// Start isolated stack from extracted archive: MC(external /opt/meshcentral,
// isolated datapath+ports)/ext/register/shim/assistbridge/front-proxy.
// ext/shim/register/bridge/webapp all run from the archive entity.
const fs=require('fs'),crypto=require('crypto'),{spawn}=require('child_process');
const {R,APP,P}=require('./common.cjs');
const svc=JSON.parse(fs.readFileSync(R+'/svc.json','utf8'));
if(!fs.existsSync(R+'/bridge/secret.txt'))fs.writeFileSync(R+'/bridge/secret.txt',crypto.randomBytes(32).toString('hex'),{mode:0o600});
const bridgeSecret=fs.readFileSync(R+'/bridge/secret.txt','utf8').trim();
fs.writeFileSync(R+'/bridge/assistsvc.json',JSON.stringify({user:svc.user,pass:svc.pass}),{mode:0o600});
fs.writeFileSync(R+'/bridge/bridge-config.json',JSON.stringify({
  mcBase:'https://127.0.0.1:'+P.mc,sockPath:R+'/bridge.sock',tcpPort:P.bridgeTcp,
  secretStorePath:R+'/bridge/assistsvc.json',tokensPath:R+'/bridge/tokens.json',
  auditDir:R+'/bridge/audit',outboxPath:R+'/bridge/outbox.jsonl',acksPath:R+'/bridge/acks.jsonl',
  replayDir:R+'/bridge/replays',disabledPath:R+'/bridge/DISABLED',coolingPath:R+'/bridge/COOLING',
  leaControlGrantsFile:R+'/bridge-grants.json',controlEnabled:true,textEnabled:true,
  requireOpenAck:false,enforceWhitelist:false},null,1),{mode:0o600});
const cleanEnv={...process.env}; for(const k of Object.keys(cleanEnv))if(/proxy/i.test(k))delete cleanEnv[k];
function start(name,cmd,args,opts={}){
  const out=fs.openSync(R+'/'+name+'.log','a');
  const c=spawn(cmd,args,{detached:true,stdio:['ignore',out,out],env:cleanEnv,...opts});
  c.unref();fs.writeFileSync(R+'/'+name+'.pid',String(c.pid));
  console.log(name,c.pid);return c.pid;
}
start('mc',require('./common.cjs').NODE,['/opt/meshcentral/node_modules/meshcentral/meshcentral.js','--datapath',R+'/mcdata'],
  {env:{...cleanEnv,NODE_PATH:'/opt/meshcentral/node_modules'}});
setTimeout(()=>{
  start('ext',require('./common.cjs').NODE,[APP+'/server/ext/server.js'],{env:{...cleanEnv,
    QFLIC_DIR:R+'/lic',QFLIC_SECRET_FILE:R+'/lic/internal.secret',QFEXT_PORT:String(P.ext),
    QFEXT_MC_URL:'wss://127.0.0.1:'+P.mc+'/control.ashx',QFEXT_DATA_DIR:R+'/extdata',
    QFEXT_MC_DATA_DIR:R+'/mcdata',QFEXT_LEA_DIR:R+'/lea',QFEXT_LEA_SIGNING_KEY_FILE:R+'/lea-signing-key.b64',
    QFR_PERMISSION_FILE:R+'/extdata/permissions.json',QFEXT_APPEALS_FILE:R+'/shimdata/appeals.json',
    QFEXT_MC_FILES_DIR:R+'/mc-files',QFEXT_REG_URL:'https://127.0.0.1:'+P.register,QFEXT_SHIM_URL:'http://127.0.0.1:'+P.shim,
    QFEXT_ASSETS_DIR:APP+'/server/ext/assets',
    QFR_NATIVE_CONFIG_FILE:R+'/native-prod.json',QFR_NATIVE_SIGNING_KEY_FILE:R+'/native-signing.pem',
    QFR_NATIVE_AUTHORITY_CONFIG_FILE:R+'/native-authority.json',
    QFR_NATIVE_TLS_PORT:String(P.native),QFR_NATIVE_TLS_CERT_FILE:R+'/reg/cert.pem',QFR_NATIVE_TLS_KEY_FILE:R+'/reg/key.pem',
    QFR_WEB_AUTHORITY_CONFIG_FILE:R+'/web-authority.json',
    QFR_LEA_SVC_USER:svc.user,QFR_LEA_SVC_PASS:svc.pass,QFR_LEA_MC_URL:'wss://127.0.0.1:'+P.mc,
    QFR_LEA_BRIDGE_GRANTS_FILE:R+'/bridge-grants.json',QFR_LEA_BRIDGE_SECRET:bridgeSecret,
    QFR_LEA_BRIDGE_SOCKET:R+'/bridge.sock'}});
  start('register',require('./common.cjs').NODE,[APP+'/server/register/server.js'],{env:{...cleanEnv,
    QFREG_CONFIG:R+'/reg/config.json',QFLIC_SECRET_FILE:R+'/lic/internal.secret'}});
  start('shim',require('./common.cjs').NODE,[APP+'/server/loginshim/server.js'],{env:{...cleanEnv,
    QF_SHIM_PORT:String(P.shim),QF_SHIM_MC_PORT:String(P.mc),QF_SHIM_DATA_DIR:R+'/shimdata',
    QFLIC_SECRET_FILE:R+'/lic/internal.secret',QFSHIM_MC_URL:'wss://127.0.0.1:'+P.mc+'/control.ashx'}});
  try{fs.unlinkSync(R+'/bridge.sock');}catch{}
  start('bridge',require('./common.cjs').NODE,[APP+'/server/assistbridge/src/bridge.js'],{env:{...cleanEnv,
    BRIDGE_CONFIG:R+'/bridge/bridge-config.json',QFR_LEA_BRIDGE_SECRET:bridgeSecret}});
  start('proxy',require('./common.cjs').NODE,[R+'/harness/proxy.cjs']);
  console.log('launched');
},8000);
