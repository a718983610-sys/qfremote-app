'use strict';

const {spawnSync} = require('node:child_process');
const {checkApp7zListing} = require('./app7z-profile.js');
function verifyApp7z(archive, run = (tool,args) => spawnSync(tool,args,{
  encoding:'utf8', timeout:10*60*1000, maxBuffer:16*1024*1024, windowsHide:true,
})) {
  const listing = run('7z',['l','-slt','--',archive]);
  const profile = checkApp7zListing(listing.status,listing.stdout);
  if (!profile.ok) return profile;
  const integrity = run('7z',['t','--',archive]);
  if (integrity.status !== 0) return {ok:false,why:'7z t failed; archive integrity not confirmed'};
  return profile;
}

if (require.main === module) {
  const result = process.argv.length === 3
    ? verifyApp7z(process.argv[2])
    : {ok:false,why:'supply one app.7z path'};
  (result.ok ? console.log : console.error)(`app.7z preflight: ${result.why}`);
  process.exitCode = result.ok ? 0 : 1;
}
module.exports = {verifyApp7z};
