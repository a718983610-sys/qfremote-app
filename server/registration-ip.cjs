'use strict';

const {isIP}=require('node:net');
const {networkInterfaces}=require('node:os');

function canonical(value) {
  if(typeof value!=='string'||value.length>64)return '';
  const ip=value.trim();
  const family=isIP(ip);
  if(family===4)return ip;
  if(family!==6||ip.includes('%'))return '';
  const v=new URL('http://['+ip+']/').hostname.slice(1,-1);
  const mapped=/^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(v);
  if(!mapped)return v;
  const hi=parseInt(mapped[1],16),lo=parseInt(mapped[2],16);
  return [hi>>8,hi&255,lo>>8,lo&255].join('.');
}
function publicRegistrationIP(value,excluded) {
  const ip=canonical(value);
  if(!ip||excluded===null||excluded?.has(ip))return '';
  if(isIP(ip)===4){
    const [a,b,c]=ip.split('.').map(Number);
    if(a===0||a===10||a===127||a>=224||(a===169&&b===254)||
       (a===100&&b>=64&&b<=127)||(a===172&&b>=16&&b<=31)||
       (a===192&&b===168)||(a===192&&b===0&&(c===0||c===2))||
       (a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113))return '';
  } else if(!/^[23][0-9a-f]{3}:/.test(ip)||/^(?:2001:db8:|2002:|3fff:)/.test(ip))return '';
  return ip;
}
function registrationExclusions(values=[]) {
  const configured=Array.isArray(values)?values:String(values??'').split(',');
  const explicit=configured.map(canonical).filter(Boolean);
  let local;
  try { local=Object.values(networkInterfaces()).flatMap(list=>list??[]).map(x=>x.address); }
  catch { return explicit.length ? new Set(explicit) : null; }
  return new Set([...explicit,...local.map(canonical).filter(Boolean)]);
}
function edgeRegistrationIP(req,excluded) {
  const peer=canonical(req?.socket?.remoteAddress);
  if(peer!=='127.0.0.1'&&peer!=='::1')return '';
  const values=req?.headersDistinct?.['cf-connecting-ip'];
  if(!Array.isArray(values)||values.length!==1)return '';
  return publicRegistrationIP(values[0],excluded);
}
module.exports={publicRegistrationIP,registrationExclusions,edgeRegistrationIP};
