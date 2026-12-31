'use strict';
// Local socket capacity, not a health/admission decision. Only request source
// pacing; never change JPEG quality, geometry, authority, input or receipts.
function createVideoPacer({now,requestRate,targetFps=60}={}){
    let desired=targetFps,blockedAt=null,nextRaiseAt=0,active=true,reductions=0,recoveries=0;
    function request(fps){
        fps=Math.max(2,Math.min(targetFps,Math.floor(fps)));
        if(!active||fps===desired)return;
        if(fps<desired)reductions++;else recoveries++;
        desired=fps;requestRate(fps);
    }
    function pressure(at){
        if(blockedAt===null)return;
        const held=Math.max(0,at-blockedAt);
        // Large frames commonly cause a brief write(false) even on a good
        // link. Do not slow those links for an ordinary short buffer drain.
        if(held<250)return;
        request(Math.min(desired,800/held));nextRaiseAt=at+2000;
    }
    return {
        blocked(){if(active&&blockedAt===null)blockedAt=now();},
        drained(){if(!active)return;pressure(now());blockedAt=null;},
        tick(){
            if(!active)return;
            const at=now();
            if(blockedAt!==null){pressure(at);return;}
            if(desired<targetFps&&at>=nextRaiseAt){request(desired+Math.max(2,Math.ceil(desired/2)));nextRaiseAt=at+2000;}
        },
        stop(){active=false;blockedAt=null;},
        view:()=>({active,requestedFps:desired,targetFps,localWriteBlocked:blockedAt!==null,reductions,recoveries,
            hostRateApplied:false,qualityChanged:false}),
    };
}
module.exports={createVideoPacer};
