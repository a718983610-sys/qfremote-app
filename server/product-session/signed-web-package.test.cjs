'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
test('packaged isolated composition imports against current standalone',()=>{
  for(const [file,key] of [
    ['signed-web-standalone','createSignedWebStandalone'],['signed-web-startup','startPreparedWeb'],
    ['signed-web-approved-site','makeApprovedWebSite'],['web-public-intake','comparePublicMaterial']
  ]) assert.equal(typeof require('./'+file+'.cjs')[key],'function');
});
test('optional launcher never listens without the independently approved materials',()=>{
  for(const n of ['signed-web-site.cjs','signed-web-approval.json']) assert.equal(fs.existsSync(path.join(__dirname,n)),false);
  const result=spawnSync(process.execPath,[path.join(__dirname,'signed-web-service.cjs')],{timeout:4000,encoding:'utf8',env:{}});
  assert.equal(result.error,undefined);
  assert.equal(result.status,1);
  assert.equal(result.stdout,'');
  assert.equal(result.stderr.trim(),'SIGNED_WEB_SERVICE_REFUSED');
});
test('default and isolated units remain separate; isolated is not auto-enabled',()=>{
  const regular=fs.readFileSync(path.join(__dirname,'qfremote-product-session.service'),'utf8');
  const isolated=fs.readFileSync(path.join(__dirname,'qfremote-product-session-isolated-web.service'),'utf8');
  assert.match(regular,/^ExecStart=.*\/standalone\.cjs$/m);
  assert.match(isolated,/^ExecStart=.*\/signed-web-service\.cjs$/m);
  assert.match(isolated,/^DynamicUser=yes$/m);
  assert.match(isolated,/^UnsetEnvironment=NODE_OPTIONS NODE_PATH$/m);
  assert.doesNotMatch(isolated,/^\[Install\]/m);
});
