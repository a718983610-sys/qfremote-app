'use strict';
// Transport fixture measurements only. No real host receipt or echo is inferred.
const {fork}=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
(async()=>{
 let child,browser;
 try{
  child=fork(path.join(__dirname,'fixtures/engine.cjs'),{stdio:['ignore','ignore','inherit','ipc']});
  const ready=await new Promise(r=>child.on('message',m=>m.ready&&r(m)));
  browser=await chromium.launch({executablePath:process.env.QF_BROWSER_EXECUTABLE||'/usr/bin/chromium',args:['--no-sandbox']});
  const samples=[];
  for(const warm of [false,true]){
   const page=await browser.newPage();
   await page.addInitScript(()=>localStorage.setItem('qf-console-cache',JSON.stringify({user:'audit',at:Date.now()})));
   await page.goto('http://127.0.0.1:'+ready.port);await page.waitForSelector('#shellRoot',{state:'visible'});
   await page.evaluate(warm=>{checkSessionIdentity=async()=>({status:'match'});if(!warm)destroySessionFrame();openSession('desktop',{name:'Computer',nodeid:'device-A'});},warm);
   await page.waitForFunction(()=>Sess.state==='connected'&&Sess.firstFrameMs!==null);
   const first=await page.evaluate(()=>({connectMs:Sess.connectMs,firstFrameMs:Sess.firstFrameMs,inputEchoMs:Sess.inputEchoMs,hostReceipt:Sess.hostReceipt}));
   await new Promise(r=>{const cb=m=>{if(m.reply===1){child.off('message',cb);r();}};child.on('message',cb);child.send({id:1,action:'drop'});});
   await page.waitForFunction(()=>Sess.state==='lost');await page.waitForFunction(()=>Sess.state==='connected');
   samples.push({warm,...first,reconnectMs:await page.evaluate(()=>Sess.reconnectMs)});
   await page.close();
  }
  const file=process.env.QF_CONNECT_MEASUREMENTS||path.join(__dirname,'evidence/measurements.json');
  fs.writeFileSync(file,JSON.stringify({scope:'Chromium + owned loopback fixture, not physical host performance',samples},null,2)+'\n');
  console.log(JSON.stringify(samples));
 }finally{if(browser)await browser.close();if(child){const done=new Promise(r=>child.once('exit',r));child.send({action:'stop'});await done;}}
})().catch(e=>{console.error(e);process.exitCode=1;});
