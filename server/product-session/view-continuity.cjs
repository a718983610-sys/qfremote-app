'use strict';
const {randomBytes}=require('node:crypto');
const isPage=v=>typeof v==='string' && /^[a-f0-9]{32}$/.test(v);
const isProof=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
function newContinuity(now=Date.now) {
  const pending=new Map();
  return Object.freeze({
    issue(page,scope,before) {
      if (!isPage(page) || !Number.isSafeInteger(before)) return null;
      const time=now(), expires=Math.min(time+90000,before);
      if (expires<=time) return null;
      for (const [key,v] of pending) if (v.expires<=time) pending.delete(key);
      if (pending.size>=128) return null;
      const key=randomBytes(32).toString('hex');
      pending.set(key,{page,scope:JSON.stringify(scope),expires});
      return key;
    },
    consume(key,page,scope) {
      if (!isPage(page)||!isProof(key))return false;
      const value=pending.get(key);
      if (!value)return false;
      if (value.expires<=now()) {pending.delete(key);return false;}
      if (value.page!==page || value.scope!==JSON.stringify(scope))return false;
      pending.delete(key);
      return true;
    },
    remove(key){pending.delete(key);},
  });
}
module.exports={newContinuity,isPage,isProof};
