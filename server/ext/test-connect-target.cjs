'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t,{href='https://app.qfremote.top/console-engine/?node=device-A&qfm=frame',current='device-A',channel}={}){
 const {loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);
 w.connectionCalls=[];w.textCalls=[];w.clipCalls=[];w.navigation=[];
 w.engine={location:{href},currentNode:current===null?null:{_id:current?'node//'+current:''},
  connectDesktop:()=>w.connectionCalls.push(current),
  showDeskTypeEx:text=>w.textCalls.push(text),deskClipboardInFunction:()=>w.clipCalls.push('read'),
  meshserver:{send:value=>w.clipCalls.push(value)},
 };
 if(channel)w.engine.desktop={State:3,nodeid:'node//'+channel,m:{setClipboard:text=>w.clipCalls.push(text)}};
 w.documentMock={querySelector:()=>({textContent:'Disconnected'})};
 run("Sess.active=true;Sess.state='lost';Sess.kind='desktop';Sess.nodeid='device-A';Sess.vm=11;Sess.lastConnectTry=0;Sess.connectAttempts=[];Sess.frame={contentWindow:window.engine,contentDocument:window.documentMock};frameNavigate=url=>window.navigation.push(url);");
 return{w,run};
}
for(const href of [
 'https://app.qfremote.top/console-engine/?node=device-A-other&qfm=frame',
 'https://app.qfremote.top/console-engine/?node=device-B&qfm=warm#node=device-A&qfm=frame',
 'https://app.qfremote.top/console-engine/?node=device-A&node=device-B&qfm=frame',
 'https://app.qfremote.top/console-engine/?node=device-A&qfm=frame-other',
 'https://other.example/console-engine/?node=device-A&qfm=frame',
])test('a similar or ambiguous frame URL cannot receive the original connection: '+href,async t=>{
 const{w,run}=await fixture(t,{href});assert.equal(run('driveConnect()'),false);assert.equal(w.connectionCalls.length,0);
});
test('a stale currentNode or stale redirector never receives connect, text, or clipboard for another device',async t=>{
 for(const config of [{current:'device-B',channel:'device-B'},{current:'device-A',channel:'device-B'},{current:'',channel:'device-B'}]){
  const{w,run}=await fixture(t,config);
  assert.equal(run('driveConnect()'),false);
  assert.equal(run('sendDeskText("hello")'),false);assert.equal(run('setDeskClipboard("hello")'),false);
  assert.equal(run('copyDeskClipboard()'),false);
  assert.equal(w.connectionCalls.length+w.textCalls.length+w.clipCalls.length,0);
 }
});
test('encoded legitimate device IDs reconnect to exactly that device without a substring comparison',async t=>{
 const{w,run}=await fixture(t,{href:'https://app.qfremote.top/console-engine/?node=device%2BA&qfm=frame',current:'device+A'});
 run("Sess.nodeid='device+A';");assert.equal(run('driveConnect()'),true);assert.equal(w.connectionCalls.length,1);
});
test('an authenticated original frame remains usable for text and clipboard independently of picture freshness',async t=>{
 const{w,run}=await fixture(t,{channel:'device-A'});
 assert.equal(run('sendDeskText("hello")'),true);assert.equal(run('setDeskClipboard("clipboard")'),true);
 assert.deepEqual([...w.textCalls],['hello']);assert.equal(w.clipCalls.length,1);
});
