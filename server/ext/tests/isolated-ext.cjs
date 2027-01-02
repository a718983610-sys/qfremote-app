'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Configure all local stores before importing server.js. Do not grant
// permission to initialize an empty production ledger in order to test.
function isolate(dir) {
  const at = name => path.join(dir,name);
  const license = at('license');
  fs.mkdirSync(license,{recursive:true});
  fs.writeFileSync(path.join(license,'state.json'),JSON.stringify({
    version:1,accounts:{},keys:{},keyStrHashes:{},grantsByOrder:{},bans:[],
    regLedger:{byDevice:{},byIp:{}}
  }),{mode:0o600,flag:'wx'});
  const {privateKey}=require('node:crypto').generateKeyPairSync('ed25519');
  const key=privateKey.export({format:'jwk'});
  const material=Buffer.concat([Buffer.from(key.d,'base64url'),Buffer.from(key.x,'base64url')]);
  fs.writeFileSync(at('signing.key'),material.toString('base64'),{mode:0o600,flag:'wx'});
  fs.writeFileSync(at('permissions.json'),'{}',{mode:0o600,flag:'wx'});
  Object.assign(process.env,{
    QFEXT_NO_LISTEN:'1', QFLIC_DIR:license, QFEXT_DIR:dir,
    QFEXT_DATA_DIR:at('data'), QFEXT_MC_DATA_DIR:at('mc'),
    QFEXT_MC_URL:'ws://127.0.0.1:1', QFEXT_PRESENCE_OBSERVE:'0',
    QFEXT_DB_FILE:at('mc.db'), QFEXT_LEDGER_FILE:at('accounts.json'),
    QFEXT_APPEALS_FILE:at('appeals.json'), QFEXT_LICENSE_MIRROR_FILE:at('mirror.json'),
    QFEXT_ASSISTANT_TOKEN_FILE:at('review.token'), QFLIC_SECRET_FILE:at('license/internal.secret'),
    QFEXT_LEA_DIR:at('lea'), QFEXT_LEA_SIGNING_KEY_FILE:at('signing.key'),
    QFR_PERMISSION_FILE:at('permissions.json'), QFPROFILE_WORDS_FILE:at('words.json'),
    QFEXT_ASSETS_DIR:at('assets'), QFEXT_MC_FILES_DIR:at('mc-files'),
    QFR_LEA_BRIDGE_GRANTS_FILE:at('grants'), QFR_LEA_BRIDGE_BINDINGS_FILE:at('bindings'),
    QFR_LEA_BRIDGE_SOCKET:at('test.sock'), QFR_FAST_AUTHORITY_FILE:at('authority')
  });
}
module.exports={isolate};
