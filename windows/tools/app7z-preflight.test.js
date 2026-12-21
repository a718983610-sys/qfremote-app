'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {verifyApp7z} = require('./app7z-preflight.js');

const header = (method='LZMA2:20 BCJ') =>
  `Type = 7z\nMethod = ${method}\nSolid = -\n----------\nPath = QFRemote.exe\n`;
test('Windows preflight checks the archive header, then integrity, on the same file', () => {
  const calls = [];
  const result = verifyApp7z('/fixture/app.7z',(tool,args) => {
    calls.push([tool,args]);
    return {status:0,stdout:header()};
  });
  assert.equal(result.ok,true);
  assert.deepEqual(calls,[['7z',['l','-slt','--','/fixture/app.7z']],['7z',['t','--','/fixture/app.7z']]]);
});
test('a profile mismatch does not continue to integrity; bad integrity or missing 7z fails closed', () => {
  let calls = 0;
  assert.equal(verifyApp7z('bad',() => {calls++; return {status:0,stdout:header('LZMA2:21 BCJ')};}).ok,false);
  assert.equal(calls,1);
  assert.equal(verifyApp7z('bad',(_tool,args) => ({status:args[0]==='t'?2:0,stdout:header()})).ok,false);
  assert.equal(verifyApp7z('bad',() => ({status:null})).ok,false);
});
