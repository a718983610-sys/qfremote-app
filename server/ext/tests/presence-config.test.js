const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../server'),'utf8');
const start=source.indexOf('const presenceObserver =');
const end=source.indexOf('function presenceObserverScheduleReconnect',start);
test('D06 loads observer configuration and retries after missing configuration',()=>{
 let reads=0,available=false;
 const context=vm.createContext({fs:{readFileSync:()=>{reads++;if(!available)throw Error('missing');return JSON.stringify({svcUser:'fixture',svcPass:'synthetic',mcUrl:'wss://localhost/'});}}});
 vm.runInContext(source.slice(start,end),context);
 assert.equal(context.presenceObserverConfig(),null);assert.equal(reads,1);
 available=true;assert.equal(context.presenceObserverConfig().svcUser,'fixture');assert.equal(reads,2);
 assert.equal(context.presenceObserverConfig().svcUser,'fixture');assert.equal(reads,2);
});
