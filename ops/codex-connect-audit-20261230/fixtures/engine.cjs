'use strict';
// Owned loopback transport fixture. This is not MeshCentral, a real host,
// a Pro video adapter, or a source of production credentials/receipts.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {WebSocketServer,WebSocket}=require('ws');
const root=path.resolve(__dirname,'../../../server/webapp');
let online=true,sequence=0;const inputs=[],connections=new Set();
const engine='<!doctype html><meta charset="utf-8"><span id="deskstatus">Disconnected</span><canvas id="Desk" width="64" height="64"></canvas><script>'+
 [
 "var currentNode={_id:'node//'+new URL(location.href).searchParams.get('node')},desktop=null,xxdialogMode=0,ws=null;var nativeInputs=[];",
 "function connectDesktop(){if(ws&&(ws.readyState===0||ws.readyState===1))return;ws=new WebSocket(location.origin.replace('http','ws')+'/fixture/relay?node='+encodeURIComponent(currentNode._id));",
 "ws.onopen=function(){desktop={State:3,nodeid:currentNode._id,m:{Canvas:document.getElementById('Desk').getContext('2d'),KeyAction:{DOWN:1,UP:2,NONE:0,SCROLL:4},SendMouseMsg:function(action,e){dispatch('mouse',{action:action,x:e.pageX,y:e.pageY});},setClipboard:function(text){return dispatch('clipboard',text);}}};document.getElementById('deskstatus').textContent='Connected';};",
 "ws.onmessage=async function(event){var p=JSON.parse(event.data);if(p.kind==='frame'&&desktop){var canvas=new OffscreenCanvas(64,64),ctx=canvas.getContext('2d');ctx.fillStyle=p.color;ctx.fillRect(0,0,64,64);desktop.m.Canvas.drawImage(canvas,0,0);}};",
 "ws.onclose=function(){desktop=null;document.getElementById('deskstatus').textContent='Disconnected';};}",
 "function dispatch(type,value){if(!ws||ws.readyState!==1)return false;ws.send(JSON.stringify({kind:'input',type:type,value:value}));return true;}",
 "function showDeskTypeEx(text){return dispatch('keyboard',text);}function deskClipboardInFunction(){return dispatch('clipboard-read','');}function go(){}",
 "window.addEventListener('pagehide',function(){if(ws)ws.close();});",
 ].join('\n')+'</script>';
const wss=new WebSocketServer({noServer:true});
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://local'),p=url.pathname;
 if(p.startsWith('/console-engine')){res.setHeader('content-type','text/html');res.end(engine);return;}
 if(p.includes('/api/')||p==='/api/device/presence'){
  res.setHeader('content-type','application/json');
  if(p==='/license/api/me')return res.end(JSON.stringify({ok:true,username:'audit',hasKey:true,webEnabled:true,entitlement:{proActive:false}}));
  if(p==='/home/api/stats')return res.end(JSON.stringify({ok:true,displayName:'Audit',devices:[{name:'Computer',nodeid:'device-A',online:true,os:'fixture'}]}));
  if(p==='/api/device/presence')return res.end(JSON.stringify({ok:true,code:'STALE',online:false,fresh:false}));
  if(p==='/api/device/resolve')return res.end(JSON.stringify({ok:false,code:'NOT_FOUND'}));
  return res.end(JSON.stringify({ok:false,code:'FIXTURE_UNAVAILABLE'}));
 }
 const file=path.resolve(root,'.'+(p==='/'?'/index.html':p));
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
 res.setHeader('content-type',path.extname(file)==='.js'?'text/javascript':path.extname(file)==='.css'?'text/css':'text/html');fs.createReadStream(file).pipe(res);
});
server.on('upgrade',(req,socket,head)=>wss.handleUpgrade(req,socket,head,ws=>{
 const p=new URL(req.url,'http://local');
 if(p.pathname==='/control.ashx'){
  ws.on('message',v=>{let m;try{m=JSON.parse(v);}catch{return;}ws.send(JSON.stringify({action:'nodes',responseid:m.responseid,nodes:{'mesh//owned':[{_id:'node//device-A',name:'Computer',conn:1}]}}));});return;
 }
 if(p.pathname!=='/fixture/relay'||!online){ws.close();return;}
 const id=++sequence;connections.add(ws);ws.fixtureId=id;
 const frame=()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({kind:'frame',color:'#808080'}));};
 frame();const timer=setInterval(frame,100);
 ws.on('message',value=>{const item=JSON.parse(value);if(item.kind==='input'){inputs.push({client:id,node:p.searchParams.get('node'),...item});frame();}});
 ws.on('close',()=>{clearInterval(timer);connections.delete(ws);});
}));
process.on('message',m=>{
 if(m.action==='offline'){online=!m.value;if(!online)for(const ws of connections)ws.close();}
 if(m.action==='drop')for(const ws of connections)ws.close();
 if(m.action==='clear')inputs.length=0;
 if(m.action==='stop'){for(const ws of wss.clients)ws.terminate();server.closeAllConnections();server.close(()=>process.exit(0));return;}
 process.send?.({reply:m.id,inputs,connected:connections.size});
});
server.listen(Number(process.env.FIXTURE_PORT||0),'127.0.0.1',()=>process.send?.({ready:true,port:server.address().port}));
