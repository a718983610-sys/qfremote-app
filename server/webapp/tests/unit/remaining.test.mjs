import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp,tick,deferred} from './load-app.mjs';
for(const page of ['device','files'])test('B06 '+page+' rejects old-account stats before global assignment',async t=>{
 const {w,run}=loadApp(t),flight=deferred();w.fixtureApi=()=>flight.promise;
 run("S.user='a';S.sessGen=1;S.stats=null;api=window.fixtureApi;window.pending=Views."+page+"(document.getElementById('view'),'PC',renderSeq)");
 run("S.user='b';S.sessGen++;clearAccountData()");
 flight.resolve({status:200,json:{ok:true,devices:[{name:'PC-A'}]}});await run('window.pending');
 assert.equal(run('S.stats'),null);
});
