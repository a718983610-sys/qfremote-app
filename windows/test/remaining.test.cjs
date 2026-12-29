const {test}=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm');
const devices=require('../devices');
test('W18 numeric connection masks use the same agent bit as the server',()=>{const nodes=[0,1,2,3,5,'1',null].map((conn,i)=>({_id:'node//n'+i,name:'n'+i,conn}));const result=devices.normalizeNodes({group:nodes},{});const list=result.groups.flatMap(g=>g.devices);assert.deepEqual(list.map(d=>d.online),[false,true,false,true,true,false,false]);assert.equal(result.onlineCount,3);});
