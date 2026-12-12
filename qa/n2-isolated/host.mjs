export const contract=Object.freeze({ordinaryFen:Object.freeze([200,600,990,1800]),proFen:Object.freeze([200,600,1800]),permanentProForSale:false,exchangePoints:2000,exchangeDays:7,computer:2,mobileShared:2,proBindings:'UNLIMITED',limitedOrder:'legalAcquiredAt,immutableSequence'});
const prefs=new Set(['default','dark','light']);
export function fixtureHost(privateSession){
 const perAccount=new Map();
 return m=>{
  const id=privateSession(); const deny={ok:false,businessAuthority:false};
  if(!id||typeof id!=='string'||!m||!['load','save'].includes(m.op)||
    Object.keys(m).some(k=>!['op',...(m.op==='save'?['theme']:[])].includes(k)))return deny;
  if(m.op==='save'){if(!prefs.has(m.theme))return deny;perAccount.set(id,m.theme);}
  return {ok:true,theme:perAccount.get(id)??'default',businessAuthority:false};
 };
}
export function appearance(state,effectivePro,propose){
 const base={theme:'default',realServiceAuthorized:false};
 if(state==='ALLOW'&&effectivePro===true)return {...base,theme:propose(),status:'synthetic-only'};
 return {...base,status:({DENY:'stop',UNKNOWN:'not-generated',UNAVAILABLE:'error-safe-default'})[state]??'not-generated'};
}
