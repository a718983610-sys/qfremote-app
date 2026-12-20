'use strict';
const {contextBridge,ipcRenderer}=require('electron');
const CAPABILITIES = Object.freeze(['qfr-product-list','qfr-product-next','qfr-product-view',
  'qfr-product-pull','qfr-product-stop','qfr-product-resume']);
const valid = k=>typeof k==='string' && /^[a-f0-9]{32}$/.test(k);
const refused = ()=>Promise.resolve({state:'unavailable'});
contextBridge.exposeInMainWorld('qfrProduct',Object.freeze({
  login:(action,account,password)=>ipcRenderer.invoke('qfr-product-login',action,account,password).catch(()=>false),
  logout:()=>ipcRenderer.invoke('qfr-product-logout').catch(()=>{}),
  feedback:()=>ipcRenderer.invoke('qfr-product-feedback').catch(()=>false),
  list:()=>ipcRenderer.invoke('qfr-product-list'),
  next:()=>ipcRenderer.invoke('qfr-product-next'),
  view:k=>valid(k)?ipcRenderer.invoke('qfr-product-view',k):refused(),
  pull:k=>valid(k)?ipcRenderer.invoke('qfr-product-pull',k):refused(),
  resume:()=>ipcRenderer.invoke('qfr-product-resume'),
  stop:()=>ipcRenderer.invoke('qfr-product-stop'),
  touch:(action,payload={})=>['availability','tap','key','double','right','scroll','copy','paste'].includes(action)
    ?ipcRenderer.invoke('qfr-product-touch',action,payload).catch(refused):refused(),
  onReset:fn=>{
    if (typeof fn!=='function') return;
    ipcRenderer.on('qfr-product-clear',(_event,reason)=>fn(reason));
  },
}));
