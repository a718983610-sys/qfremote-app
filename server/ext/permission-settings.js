'use strict';
// QFR 内置权限设置（站长定版 2026-12-25）：开关都在设置里，可权限全开；
// 系统层级默认开；后端不搞多权限门；已授权不逐次审批。
// 服务端仅保留账号设备归属、有效凭据、权益到期、撤权核验。
const ITEMS = ['screen','input','clipboard','files','audio','system'];
function defaults() {
  const items = {}; for (const k of ITEMS) items[k] = true; // 分项默认开，含 system 系统层级
  return { master: true, items };
}
function normalize(raw) {
  const d = defaults(); if (!raw || typeof raw !== 'object') return d;
  if (typeof raw.master === 'boolean') d.master = raw.master;
  if (raw.items && typeof raw.items === 'object')
    for (const k of ITEMS) if (typeof raw.items[k] === 'boolean') d.items[k] = raw.items[k];
  return d;
}
// 已授权且开关开 -> 直接放行，不逐次审批；关开关立即停。
function allows(settings, item, ctx = {}) {
  const s = normalize(settings);
  if (!ctx.owner) return { ok:false, reason:'not-owner' };
  if (!ctx.credentialValid) return { ok:false, reason:'credential' };
  if (ctx.expired) return { ok:false, reason:'expired' };
  if (ctx.revoked) return { ok:false, reason:'revoked' };
  if (!s.master) return { ok:false, reason:'master-off' };
  if (!ITEMS.includes(item)) return { ok:false, reason:'unknown-item' };
  if (!s.items[item]) return { ok:false, reason:'item-off' };
  return { ok:true, approval:'none' };
}
const MANUAL_TEXT='权限开关在API功能里：全开+画面/键鼠/剪贴板/文件/音频/系统层级分项，所有用户默认全开，已授权直通不逐次审批，关掉立即停。';

const fs=require('fs'), path=require('path');
const COMMAND_ITEM={'ui.snapshot':'screen','ui.tree':'screen','ui.click':'input','ui.input':'input','app.open':'input','app.close':'input','file.read':'files','file.write':'files','script.run':'system','sys.info':'system','sys.ping':'system','sys.reset':'system','sys.handshake':'system','lea.pause':'system','lea.resume':'system','lea.revoke-all-keys':'system','lea.authorize-dangerous':'system','lea.revoke-dangerous-consent':'system','emergency_stop.recover':'system'};
function createStore(file){
  function load(){ let v; try{v=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){throw Error('permission-store-unavailable');}
    if(!v||typeof v!=='object'||Array.isArray(v))throw Error('permission-store-invalid');
    for(const r of Object.values(v)){ if(!r||!Number.isSafeInteger(r.generation)||r.generation<1||!r.settings||typeof r.settings.master!=='boolean'||!r.settings.items||!ITEMS.every(k=>typeof r.settings.items[k]==='boolean'))throw Error('permission-record-invalid'); }
    return Object.assign(Object.create(null),v); }
  function save(v){ fs.mkdirSync(path.dirname(file),{recursive:true}); const t=file+'.tmp'; fs.writeFileSync(t,JSON.stringify(v,null,2),{mode:0o600}); fs.renameSync(t,file); }
  return {
    get(account){ const r=load()[String(account)]; return {settings:normalize(r&&r.settings), generation:(r&&r.generation)||0}; },
    set(account,patch){ const all=load(), cur=this.get(account), next=normalize(Object.assign({},cur.settings,patch,{items:Object.assign({},cur.settings.items,(patch&&patch.items)||{})}));
      const turnedOff=(!next.master&&cur.settings.master)||ITEMS.some(k=>cur.settings.items[k]&&!next.items[k]);
      const generation=cur.generation+1; all[String(account)]={settings:next,generation,updated_at:Date.now()}; save(all);
      return {settings:next,generation,turnedOff}; },
    check(account,command){ const item=Object.hasOwn(COMMAND_ITEM,command)?COMMAND_ITEM[command]:null;
      if(!item)return {ok:false,reason:'unknown-command',item:'unknown'};
      try{const {settings,generation}=this.get(account); const r=allows(settings,item,{owner:true,credentialValid:true}); return {...r,item,generation,settings};}catch(e){return {ok:false,reason:'permission-store-unavailable',item};} }
  };
}
module.exports = { ITEMS, defaults, normalize, allows, MANUAL_TEXT, COMMAND_ITEM, createStore };
