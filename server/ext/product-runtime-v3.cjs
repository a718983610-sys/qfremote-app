'use strict';
// Compose inside the trusted TLS host. No implicit file locations, private
// keys, environment-supplied module names or network listeners.
const {createStandalone}=require('../product-session/standalone.cjs');
const {createNativeAccounts}=require('../product-session/native-accounts.cjs');
const {openLocalAuthority}=require('../product-session/local-authority.cjs');
const {createAccountHttp}=require('./account-http-v3.cjs');
const {openAccountRuntime}=require('./account-runtime-v3.cjs');

function createProductRuntime({origin,tls,storage,lea,executionReady=false,software,web,feedbackCredential,inbox}){
  if(!tls||!storage?.file||((software||lea)&&typeof storage.purgeExternal!=='function'))
    throw Error('ACCOUNT_CONFIGURATION_REQUIRED');
  const runtime=openAccountRuntime(storage);
  let accounts,native,authority;
  function close(){authority?.close();runtime.close();}
  try{
    if(software){
      if(!storage.registerEntitlement||software.gateway.origin!==origin)throw Error('AUTHORITY_REQUIRED');
      authority=openLocalAuthority({...software.authority,
        readSessionByHash:h=>accounts?.readSessionByHash(h)}, {bootstrap:software.initialize===true});
      if(!authority)throw Error('AUTHORITY_UNAVAILABLE');
      native={...software.gateway,verifierConfig:authority.verifierConfig};
      accounts=createNativeAccounts({...software.issuer,native,authority,
        authenticate:runtime.authenticate,isActive:runtime.isActive});
      native.readNativeSession=accounts.readNativeSession;
    }
    const accountHttp=createAccountHttp({runtime,origin,lea,allowExecution:executionReady});
    const server=createStandalone({tls,web,native,accounts,accountHttp,feedbackCredential,inbox});
    server.once('close',close);
    return Object.freeze({server,pair:accounts?.pair,enroll:runtime.enroll});
  }catch(error){close();throw error;}
}
module.exports={createProductRuntime};
