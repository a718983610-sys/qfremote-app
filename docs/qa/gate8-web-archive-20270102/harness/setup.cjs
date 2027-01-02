'use strict';
// Adapted from gate6-web-shots setup.cjs; code under test = extracted archive.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFileSync}=require('child_process');
const {R,APP,P,ORIGIN}=require('./common.cjs');
for(const d of ['mcdata','lic','lea','extdata','shimdata','reg','native/storage','native/state','native/keys','native/replay','mc-files','web/storage','web/state','web/keys','bridge/audit','bridge/replays','desktop-home'])
  fs.mkdirSync(path.join(R,d),{recursive:true,mode:0o700});
const w=(p,c,m=0o600)=>{if(!fs.existsSync(p))fs.writeFileSync(p,c,{mode:m});};
if(!fs.existsSync(R+'/reg/cert.pem'))execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','2','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',R+'/reg/key.pem','-out',R+'/reg/cert.pem'],{stdio:'ignore'});
w(R+'/lic/internal.secret',crypto.randomBytes(32).toString('hex'));
w(R+'/extdata/permissions.json','{}');
// explicit fresh license ledger provisioning (ext refuses missing ledger)
w(R+'/lic/state.json',JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}));
const leaKp=crypto.generateKeyPairSync('ed25519');
const seed=leaKp.privateKey.export({type:'pkcs8',format:'der'}).subarray(-32);
const pub=leaKp.publicKey.export({type:'spki',format:'der'}).subarray(-32);
w(R+'/lea-signing-key.b64',Buffer.concat([seed,pub]).toString('base64'));
const nk=crypto.generateKeyPairSync('ed25519');
w(R+'/native-signing.pem',nk.privateKey.export({type:'pkcs8',format:'pem'}));
const origin='https://127.0.0.1:'+P.mc;
w(R+'/native-prod.json',JSON.stringify({gateway:'qfr-native-gateway-webarchive',issuer:'webarchive-issuer',deployment:'webarchive-isolated',origin,webAssetSha256:'a'.repeat(64)}));
const {provisionNativeAuthorityKeys}=require(APP+'/server/product-session/native-authority-assembly.cjs');
if(!fs.readdirSync(R+'/native/keys').length)provisionNativeAuthorityKeys(R+'/native/keys');
w(R+'/native-authority.json',JSON.stringify({deployment:'webarchive-isolated',origin,issuer:'webarchive-issuer',mode:'isolated',
 pins:{kind:'isolated',coordinator:'native-head',mapping:'native-login',login:'native-login',binding:'native-acl',revocation:'native-acl',license:'native-license'},
 storageRoot:R+'/native/storage',stateDir:R+'/native/state',keysDir:R+'/native/keys',replayDir:R+'/native/replay',bootstrap:true}));
const {provisionWebAuthorityKeys}=require(APP+'/server/product-session/web-authority-assembly.cjs');
if(!fs.readdirSync(R+'/web/keys').length)provisionWebAuthorityKeys(R+'/web/keys');
w(R+'/web/ingress-secret',crypto.randomBytes(32).toString('base64url')+'\n');
w(R+'/web-authority.json',JSON.stringify({deployment:'webarchive-web-isolated',origin:ORIGIN,
 pins:{kind:'isolated',coordinator:'web-head',mapping:'web-login',login:'web-login',binding:'web-acl',revocation:'web-acl',license:'web-license'},
 storageRoot:R+'/web/storage',stateDir:R+'/web/state',keysDir:R+'/web/keys',
 ingressSecretFile:R+'/web/ingress-secret',bootstrap:true}));
w(R+'/mcdata/config.json',JSON.stringify({settings:{port:P.mc,aliasPort:P.mc,agentPort:P.agent,redirPort:0,newAccounts:false,cert:'127.0.0.1',agentAllowedIP:'127.0.0.1/32',allowLoginToken:true,webRTC:false},
 domains:{'':{title:'QFRemote-webarchive',newAccounts:false,certUrl:origin}}},null,1));
let svc; try{svc=JSON.parse(fs.readFileSync(R+'/svc.json','utf8'));}catch{svc={user:'websvc',pass:'WebSvc!'+crypto.randomBytes(9).toString('hex')};w(R+'/svc.json',JSON.stringify(svc));}
w(R+'/reg/config.json',JSON.stringify({port:P.register,bind:'127.0.0.1',tlsKey:R+'/reg/key.pem',tlsCert:R+'/reg/cert.pem',
 svcUser:svc.user,svcPass:svc.pass,mcUrl:'wss://127.0.0.1:'+P.mc+'/control.ashx',
 stateFile:R+'/reg/state.json',logFile:R+'/reg/reg.log',accountsFile:R+'/reg/accounts.json'}));
// isolated MC service account (offline CLI, before MC starts)
if(!fs.existsSync(R+'/svc-created')){
  const mc='/opt/meshcentral/node_modules/meshcentral/meshcentral.js';
  execFileSync(require('./common.cjs').NODE,[mc,'--datapath',R+'/mcdata','--createaccount',svc.user,'--pass',svc.pass],{stdio:'pipe'});
  execFileSync(require('./common.cjs').NODE,[mc,'--datapath',R+'/mcdata','--adminaccount',svc.user],{stdio:'pipe'});
  w(R+'/svc-created','1');
}
console.log('setup ok');
