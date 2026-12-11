'use strict';
// The service securely supplies the authenticated principal and all dependencies.
// No switches, paths, authorizations or adapters can be selected by the caller.
function createDeletionHttp({ owner, coordinator=null, authenticate, verifyPassword, readBody, reply }) {
  const allowed=new Set(['preflight','confirm','status','restore','retry']);
  return async function route(req,res,pathname) {
    const action=pathname.slice('/admin/api/w7/deletion/'.length);
    const deny=(status,code)=>reply(res,status,{ok:false,code});
    if(!pathname.startsWith('/admin/api/w7/deletion/') || !allowed.has(action))return deny(404,'NOT_FOUND');
    if(req.method!=='POST')return deny(405,'METHOD_NOT_ALLOWED');
    try {
      const session=await authenticate(req);
      if(!session || session.user!==owner || session.ownerSession!==true)return deny(403,'OWNER_ONLY');
      const b=await readBody(req);
      if(!b || b.__tooLarge || Array.isArray(b) || typeof b!=='object')return deny(400,'INVALID_BODY');
      if(typeof b.password!=='string' || !b.password || !(await verifyPassword(session.user,b.password)))return deny(401,'BAD_PASSWORD');
      if(!coordinator)return deny(503,'AUTHORITY_MAPPING_UNAVAILABLE');
      const actor={user:session.user,role:'owner',source:'management-session',recentPasswordVerified:true};
      const str=(k,n)=>typeof b[k]==='string' && b[k].trim().length>0 && b[k].length<=n;
      let result;
      if(action==='preflight'){if(!str('target',256))return deny(400,'TARGET_REQUIRED');result=await coordinator.preflight(actor,b.target)}
      else if(action==='confirm'){
        if(!str('planId',128)||!str('confirmName',256)||!str('target',256)||!str('reason',500)||!str('authorityBasis',500))return deny(400,'SECOND_CONFIRMATION_REQUIRED');
        // No public shortcut to waive the protection window.
        result=await coordinator.confirm(actor,{planId:b.planId,target:b.target,confirmName:b.confirmName,reason:b.reason,authorityBasis:b.authorityBasis});
      }else{
        if(!str('operationId',128))return deny(400,'OPERATION_REQUIRED');
        result=await coordinator[{retry:'execute',restore:'restore',status:'status'}[action]](actor,b.operationId);
      }
      return reply(res,200,{ok:true,...result});
    }catch(e){
      const known=['NOT_FOUND','PROTECTED_TARGET','PROTECTED_OR_UNVERIFIED_TARGET','PLAN_EXPIRED','PLAN_CHANGED','SECOND_CONFIRMATION_REQUIRED','RESTORE_FORBIDDEN','IN_PROGRESS'];
      if(known.includes(e.code))return deny(e.code==='NOT_FOUND'?404:409,e.code);
      return deny(503,'AUTHORITY_UNAVAILABLE');
    }
  };
}
module.exports={createDeletionHttp};
