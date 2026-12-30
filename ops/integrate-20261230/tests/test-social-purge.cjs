'use strict';
/* Batch-3 rewrite: deletion social chain semantics (gate receive +
 * transport step receipt alignment). Old night local-JSON assertions
 * (purgeFriendState/anonymizeForum rename-keep-body) retired with that
 * ruling; the local module is dual-retained unwired in
 * account-social-purge-local-legacy.cjs, keep/drop pending decision.
 * This test only asserts it exists and the chain does not reference it. */
const assert=require('node:assert'); const path=require('node:path'); const fs=require('node:fs');
const EXT=path.join(__dirname,'../../..','server/ext');
const S=require(path.join(EXT,'account-social-purge.cjs'));
const G=require(path.join(EXT,'account-delete-gate.cjs'));
let n=0; const ok=(name,c)=>{assert(c,name);n++;console.log('PASS',name);};
const ctx={subject:'registered-1',operationId:'delete-1',idempotencyKey:'delete-1/delete-social'};
const receipt=service=>({username:'alice',...ctx,service,ok:true});
(async()=>{
 ok('dual-key not armed without secrets', G.decideDualKey({}).code==='NOT_ARMED');
 ok('dual-key rejects wrong', G.decideDualKey({'x-qf-internal-secret':'a','x-qf-delete-secret':'x'},{internalSecret:'a',deleteSecret:'b'}).code==='DUAL_KEY');
 ok('dual-key accepts both', G.decideDualKey({'x-qf-internal-secret':'a','x-qf-delete-secret':'b'},{internalSecret:'a',deleteSecret:'b'}).ok);
 ok('same secret twice not configured', G.secretsConfigured({internalSecret:'a',deleteSecret:'a'})===false);
 const off=S.createDeleteSocialStep({enabled:()=>false,postFriends:async()=>receipt('friends'),postForum:async()=>receipt('forum')});
 ok('step default NOT_ARMED', (await off('alice',ctx)).code==='NOT_ARMED' && off.available()===false);
 const half=S.createDeleteSocialStep({enabled:()=>true,postFriends:async()=>receipt('friends'),postForum:async()=>({ok:false})});
 ok('half failure not ok', (await half('alice',ctx)).ok===false);
 const full=S.createDeleteSocialStep({enabled:()=>true,postFriends:async()=>receipt('friends'),postForum:async()=>receipt('forum')});
 ok('full ok with aligned receipts', (await full('alice',ctx)).ok===true);
 ok('missing subject refused', (await full('alice',{})).code==='SUBJECT_UNAVAILABLE');
 let purged=0;
 const recv=await G.receive({headers:{'x-qf-internal-secret':'a','x-qf-delete-secret':'b'}},
   {service:'friends',keys:{internalSecret:'a',deleteSecret:'b'},readBody:()=>({username:'alice',...ctx}),
    purge:async()=>{purged++;return {ok:true};}});
 ok('receiver without approval/authority refuses, zero purge', recv.body.ok===false && purged===0);
 const legacy=path.join(EXT,'account-social-purge-local-legacy.cjs');
 const chain=['account-social-purge.cjs','account-delete-steps.cjs'].map(f=>fs.readFileSync(path.join(EXT,f),'utf8')).join('');
 ok('local JSON legacy dual-retained, not wired into chain',
   fs.existsSync(legacy) && !chain.includes("require('./account-social-purge-local-legacy") && !chain.includes('anonymizeForum('));
 console.log(`ALL PASS ${n}/${n}`);
})().catch(e=>{console.error(e);process.exit(1);});
