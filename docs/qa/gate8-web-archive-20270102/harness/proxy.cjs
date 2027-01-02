'use strict';
// Front proxy implementing server/nginx/PROXY-CONTRACTS.md families for the
// isolated witness (adapted from gate6 proxy.cjs, ports remapped).
// Webapp static comes from the extracted archive entity.
const https=require('https'),http=require('http'),fs=require('fs'),path=require('path'),net=require('net');
const {R,APP,P}=require('./common.cjs');
const WEBAPP=APP+'/server/webapp';
const ingress=fs.readFileSync(R+'/web/ingress-secret','utf8').trim();
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.ico':'image/x-icon','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8','.md':'text/plain; charset=utf-8'};
function upstream(p){
  if(p==='/qf-login'||p==='/appeal'||p.startsWith('/appeal/'))return{port:P.shim,proto:'http'};
  if(p==='/api/register'||p==='/register')return{port:P.register,proto:'https'};
  if(/\.ashx$/i.test(p)||/^\/(scripts|styles|images|js|novnc|mstsc|samples|sounds|translations|meshagents|meshsettings|downloads|console-engine)\//.test(p)||p==='/logout')return{port:P.mc,proto:'https'};
  if(p.startsWith('/license/')||p==='/home'||p.startsWith('/home/')||p.startsWith('/api/lea/')||p==='/api/device/resolve'||p==='/health'||p.startsWith('/points')||p.startsWith('/profile')||p==='/purchase'||p.startsWith('/admin')||p.startsWith('/assistant-api/')||p.startsWith('/growth/'))return{port:P.ext,proto:'http'};
  return null;
}
function proxyReq(req,res,up){
  const headers={...req.headers,host:req.headers.host,'x-forwarded-proto':'https','x-real-ip':'127.0.0.1','x-forwarded-for':'127.0.0.1','x-qfr-ingress':ingress};
  const lib=up.proto==='https'?https:http;
  const r=lib.request({hostname:'127.0.0.1',port:up.port,path:req.url,method:req.method,headers,rejectUnauthorized:false},u=>{
    res.writeHead(u.statusCode,u.headers);u.pipe(res);});
  r.on('error',e=>{if(!res.headersSent)res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,code:'UPSTREAM',err:String(e.message)}));});
  req.pipe(r);
}
const server=https.createServer({cert:fs.readFileSync(R+'/reg/cert.pem'),key:fs.readFileSync(R+'/reg/key.pem')},(req,res)=>{
  const p=new URL(req.url,'https://127.0.0.1').pathname;
  const up=upstream(p);
  if(up)return proxyReq(req,res,up);
  let rel=p==='/'||p==='/login'||p==='/index.html'?'index.html':decodeURIComponent(p.slice(1));
  const file=path.normalize(path.join(WEBAPP,rel));
  if(!file.startsWith(WEBAPP)||!fs.existsSync(file)||!fs.statSync(file).isFile()){
    const idx=path.join(WEBAPP,'index.html');
    res.writeHead(200,{'content-type':MIME['.html'],'cache-control':'no-store'});
    return fs.createReadStream(idx).pipe(res);
  }
  res.writeHead(200,{'content-type':MIME[path.extname(file)]||'application/octet-stream','cache-control':'no-store'});
  fs.createReadStream(file).pipe(res);
});
server.on('upgrade',(req,socket,head)=>{
  const p=new URL(req.url,'https://127.0.0.1').pathname;
  const up=upstream(p);
  if(!up){socket.destroy();return;}
  const tls=require('tls');
  const target=up.proto==='https'
    ?tls.connect({host:'127.0.0.1',port:up.port,rejectUnauthorized:false,servername:'127.0.0.1'})
    :net.connect(up.port,'127.0.0.1');
  target.on('error',()=>socket.destroy());
  target.on(up.proto==='https'?'secureConnect':'connect',()=>{
    const headers={...req.headers,'x-forwarded-proto':'https','x-qfr-ingress':ingress};
    let raw=req.method+' '+req.url+' HTTP/1.1\r\n';
    for(const[k,v]of Object.entries(headers))raw+=k+': '+v+'\r\n';
    raw+='\r\n';
    target.write(raw);if(head&&head.length)target.write(head);
    target.pipe(socket);socket.pipe(target);
  });
});
server.listen(P.proxy,'127.0.0.1',()=>console.log('proxy listening '+P.proxy));
