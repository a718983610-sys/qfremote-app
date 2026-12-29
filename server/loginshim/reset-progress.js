'use strict';
const crypto=require('node:crypto');
function createResetProgress(store) {
  function claim(token) {
    let result;
    store.update(data=>{
      const appeal=data.appeals.find(a=>a.status==='approved' && a.token===token);
      if(!appeal || appeal.resetProgress) throw Object.assign(new Error('Reset already running or awaiting reconciliation'),{code:'RESET_BUSY'});
      const attempt=crypto.randomBytes(16).toString('hex');
      appeal.resetProgress={attempt,state:'processing',startedAt:Date.now()};
      result={id:appeal.id,key:appeal.key,username:appeal.username,attempt};
    });
    return result;
  }
  function finish(claimed,state) {
    store.update(data=>{
      const appeal=data.appeals.find(a=>a.id===claimed.id);
      if(!appeal || appeal.resetProgress?.attempt!==claimed.attempt) throw Object.assign(new Error('Reset record changed'),{code:'RESET_CONFLICT'});
      if(state==='not-executed') { delete appeal.resetProgress; return; }
      if(state==='done') { appeal.status='done';delete appeal.token;appeal.doneAt=Date.now(); }
      appeal.resetProgress.state=state;
    });
  }
  return {claim,finish};
}
module.exports={createResetProgress};
