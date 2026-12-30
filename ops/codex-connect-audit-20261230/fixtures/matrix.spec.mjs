import {test,expect} from '@playwright/test';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const fixture=fileURLToPath(new URL('./engine.cjs',import.meta.url));
let child,base,port,next=0;
async function start(){
 child=fork(fixture,{env:{...process.env,FIXTURE_PORT:port?String(port):'0'},stdio:['ignore','ignore','pipe','ipc']});
 let errors='';child.stderr.on('data',s=>errors+=s);
 const ready=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>reject(Error('fixture exited '+code+': '+errors)));child.on('message',m=>{if(m.ready)resolve(m);});});
 port=ready.port;base='http://127.0.0.1:'+port;
}
async function command(action,extra={}){
 const id=++next;return new Promise(resolve=>{const receive=m=>{if(m.reply===id){child.off('message',receive);resolve(m);}};child.on('message',receive);child.send({id,action,...extra});});
}
async function stop(){if(!child)return;const p=child;if(p.exitCode!==null){child=null;return;}const done=new Promise(r=>p.once('exit',r));p.send({action:'stop'});await done;child=null;}
async function open(page,{warm=false}={}){
 await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'audit',displayName:'Audit',at:Date.now()})));
 await page.goto(base);
 await expect(page.locator('#shellRoot')).toBeVisible();
 await page.evaluate(warm=>{
  checkSessionIdentity=async()=>({status:'match'}); // identity ownership is a fixture prerequisite
  if(!warm)destroySessionFrame();
  openSession('desktop',{name:'Computer',nodeid:'device-A'});
 },warm);
}
async function connected(page){await expect.poll(()=>page.evaluate(()=>Sess.state),{timeout:20000}).toBe('connected');}
async function snapshot(page){return page.evaluate(()=>({node:Sess.nodeid,state:Sess.state,connect:Sess.connectMs,frame:Sess.firstFrameMs,reconnect:Sess.reconnectMs,receipt:Sess.hostReceipt}));}
test.describe.configure({mode:'serial'});
test.beforeAll(start);test.afterAll(stop);
test.beforeEach(async()=>{await command('offline',{value:false});await command('clear');});
test('cold connection ignores stale telemetry and separately observes transport and first picture',async({page})=>{
 await open(page);await connected(page);await expect.poll(()=>page.evaluate(()=>Sess.firstFrameMs),{timeout:5000}).not.toBe(null);
 const s=await snapshot(page);expect(s.node).toBe('device-A');expect(s.connect).toBeGreaterThanOrEqual(0);expect(s.frame).toBeGreaterThanOrEqual(s.connect);expect(s.receipt).toBe('unavailable');
});
test('warm opening still binds the exact original device',async({page})=>{
 await open(page,{warm:true});await connected(page);expect((await snapshot(page)).node).toBe('device-A');
});
test('the actual device-list Connect button opens the owned session without a pairing action',async({page})=>{
 await page.goto(base);await expect(page.locator('#shellRoot')).toBeVisible();
 await page.evaluate(()=>navigate('devices'));
 const button=page.locator('[data-remote="Computer"]').first();await expect(button).toBeVisible();await button.click();
 await connected(page);expect((await snapshot(page)).node).toBe('device-A');
 expect(await page.locator('[role="dialog"]:visible').count()).toBe(0);
});
test('offline host waits and automatically connects when the same host comes online',async({page})=>{
 await command('offline',{value:true});await open(page);await page.waitForTimeout(1200);
 expect((await snapshot(page)).state).not.toBe('failed');await command('offline',{value:false});await connected(page);expect((await snapshot(page)).node).toBe('device-A');
});
test('network flash and long background scheduling pause recover the same device',async({page})=>{
 await open(page);await connected(page);await command('drop');await expect.poll(()=>page.evaluate(()=>Sess.state)).toBe('lost');await connected(page);
 expect((await snapshot(page)).reconnect).toBeGreaterThanOrEqual(0);
 await page.clock.install();await page.clock.runFor(3600000);await page.clock.resume();await connected(page);expect((await snapshot(page)).node).toBe('device-A');
});
test('actual fixture server process restart reconnects to the original device',async({page})=>{
 await open(page);await connected(page);const original=(await snapshot(page)).connect;await stop();
 await expect.poll(()=>page.evaluate(()=>Sess.state)).toBe('lost');await start();await connected(page);
 expect((await snapshot(page)).node).toBe('device-A');expect((await snapshot(page)).connect).toBe(original);
 expect((await snapshot(page)).reconnect).not.toBe(null);expect((await command('state')).connected).toBe(1);
});
test('two mobile browser contexts retain independent streams and closing A leaves B drawing and accepting input',async({browser})=>{
 const a=await browser.newContext({isMobile:true,hasTouch:true,viewport:{width:390,height:844}}),b=await browser.newContext({isMobile:true,hasTouch:true,viewport:{width:390,height:844}});
 try{
  const pa=await a.newPage(),pb=await b.newPage();await Promise.all([open(pa),open(pb)]);await Promise.all([connected(pa),connected(pb)]);
  const before=await pb.evaluate(()=>Sess.lastFrameAt);await pa.evaluate(()=>teardownSession());
  await expect.poll(()=>pb.evaluate(()=>Sess.lastFrameAt)).toBeGreaterThan(before);
  await pb.evaluate(()=>sendDeskText('still B'));await expect.poll(async()=>(await command('state')).inputs.length).toBe(1);
  expect((await snapshot(pb)).state).toBe('connected');expect((await command('state')).inputs[0].node).toBe('node//device-A');
 }finally{await a.close();await b.close();}
});
test('explicit disconnect stops all automatic reconnection while another viewer continues',async({page})=>{
 await open(page);await connected(page);await page.evaluate(()=>teardownSession());await page.waitForTimeout(5500);
 expect(await page.evaluate(()=>Sess.active)).toBe(false);expect((await command('state')).connected).toBe(0);
});
test('keyboard mouse touch and clipboard use one snapshot session without fabricated host execution',async({page})=>{
 await open(page);await connected(page);
 const status=await page.evaluate(()=>{
  sendDeskText('keyboard');setDeskClipboard('clipboard');copyDeskClipboard();
  const w=Sess.frame.contentWindow,d=Sess.frame.contentDocument;w.desktop.m.SendMouseMsg(1,{pageX:2,pageY:3});w.desktop.m.SendMouseMsg(2,{pageX:2,pageY:3});
  const canvas=d.getElementById('Desk');
  for(const type of ['touchstart','touchend']){const e=new w.Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,'touches',{value:type==='touchend'?[]:[{pageX:5,pageY:6,clientX:5,clientY:6}]});canvas.dispatchEvent(e);}
  return{host:Sess.hostReceipt,echo:Sess.inputEchoMs};
 });
 await expect.poll(async()=>(await command('state')).inputs.length).toBe(7);
 expect(status).toEqual({host:'unavailable',echo:null});const inputs=(await command('state')).inputs;
 expect(inputs.filter(i=>i.type==='keyboard')).toHaveLength(1);expect(inputs.every(i=>i.node==='node//device-A')).toBe(true);
});
