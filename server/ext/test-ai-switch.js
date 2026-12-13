'use strict';const assert=require('assert');const {surfaceEnabled}=require('./ai-switch');
assert.equal(surfaceEnabled({enabled:true},'support'),true);
assert.equal(surfaceEnabled({enabled:true,supportEnabled:false},'support'),false);
assert.equal(surfaceEnabled({enabled:true,supportEnabled:false},'ocr'),true);
assert.equal(surfaceEnabled({enabled:true,ocrEnabled:false},'imageMod'),true);
assert.equal(surfaceEnabled({enabled:false,supportEnabled:true},'support'),true); // candidate2定版:分面显式开独立生效(生产imageMod)
assert.equal(surfaceEnabled({enabled:true,imageModEnabled:null},'imageMod'),false);
assert.equal(surfaceEnabled({enabled:false},'ocr'),false);
assert.equal(surfaceEnabled(null,'ocr'),false);
console.log('ai-switch PASS');
