'use strict';
const scopes=new Map([['tap','input'],['key','input'],['double','input'],['right','input'],['scroll','input'],['copy','clipboard:read-host'],['paste','clipboard:write-host']]);
const keys=['account','device','session','revision'],unavailable=Object.freeze({state:'unavailable'});
const exact=(p,k)=>p&&typeof p==='object'&&Object.keys(p).length===k.length&&k.every(x=>Object.hasOwn(p,x));
const point=x=>typeof x==='number'&&x>=0&&x<=1;
const code=/^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Left|Right|Up|Down)|Enter|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Tab|Space|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash)$/;
const mods=new Set(['Control','Shift','Alt','Meta']);
function normal(action,p) {
  if(action==='copy'||action==='paste')return exact(p,[])?{}:null;
  if(action==='key'){
    if(exact(p,['text'])&&typeof p.text==='string'&&p.text.length>0&&Buffer.byteLength(p.text)<=65536)return {text:p.text};
    if(exact(p,['code','modifiers'])&&typeof p.code==='string'&&code.test(p.code)&&Array.isArray(p.modifiers)&&
       p.modifiers.length<=4&&p.modifiers.every(m=>mods.has(m))&&new Set(p.modifiers).size===p.modifiers.length)return {code:p.code,modifiers:[...p.modifiers]};
    return null;
  }
  if(!['tap','double','right','scroll'].includes(action)||!exact(p,action==='scroll'?['x','y','delta']:['x','y'])||!point(p.x)||!point(p.y))return null;
  if(action==='scroll'&&(!Number.isInteger(p.delta)||p.delta===0||Math.abs(p.delta)>1200))return null;
  return action==='scroll'?{x:p.x,y:p.y,delta:p.delta}:{x:p.x,y:p.y};
}
function createTouch(authority,device,alive,clipboard,clock=()=>performance.now()){
  const source=authority?.binding,port=authority?.port;
  if(!source||source.device!==device||!keys.every(k=>typeof source[k]==='string'&&source[k].length>0&&source[k].length<=256)||
      !['permits','begin','finish'].every(k=>typeof port?.[k]==='function'))return null;
  const binding=Object.freeze(Object.fromEntries(keys.map(k=>[k,source[k]])));
  const available=action=>{try{return alive()&&scopes.has(action)&&port.permits(scopes.get(action),binding)===true;}catch{return false;}};
  const used=new Set();let busy=false;
  return Object.freeze({available,async perform(action,payload){
    if(busy||used.size>=4096)return unavailable;
    busy=true;
    try{
      let data=normal(action,payload);
      if(!data||!available(action))return unavailable;
      const end=clock()+4000,id=await port.begin(action,binding);
      if(!available(action)||clock()>=end||typeof id!=='string'||
         !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)||used.has(id))return unavailable;
      used.add(id);
      if(action==='paste'){
        const text=clipboard?.readText();
        if(typeof text!=='string'||Buffer.byteLength(text)>65536)return unavailable;
        data={text};
      }
      const result=await port.finish(action,id,binding,data);
      if(!available(action)||clock()>=end||result?.id!==id||result.action!==action||
         result.state!=='applied'||!keys.every(k=>result[k]===binding[k]))return unavailable;
      if(action==='copy'){
        if(typeof result.text!=='string'||Buffer.byteLength(result.text)>65536||!clipboard)return unavailable;
        clipboard.writeText(result.text);
      }
      return {state:'applied',openKeyboard:action==='tap'&&result.openKeyboard===true};
    }catch{return unavailable;}finally{busy=false;}
  }});
}
function qfWatchTouchRevocation(port,binding,retire) {
  if(!binding||typeof port?.watchRevocation!=='function')return null;
  const keys=['account','device','session','revision'];
  const snapshot=Object.freeze(Object.fromEntries(keys.map(k=>[k,binding[k]])));
  if(!keys.every(k=>typeof snapshot[k]==='string'&&snapshot[k].length>0&&snapshot[k].length<=256))return null;
  let active=true,detach=null;
  const stop=()=>{active=false;const cancel=detach;detach=null;try{cancel?.();}catch{}};
  try{
    const cancel=port.watchRevocation(snapshot,notice=>{
      if(!active||!notice||!keys.every(k=>notice[k]===snapshot[k]))return;
      stop();retire();
    });
    if(typeof cancel!=='function'){stop();return null;}
    detach=cancel;if(!active){stop();return null;}
    return stop;
  }catch{stop();return null;}
}
function watchRevocation(authority,retire) {
  return qfWatchTouchRevocation(authority?.port,authority?.binding,retire);
}
module.exports={createTouch,normal,watchRevocation};
