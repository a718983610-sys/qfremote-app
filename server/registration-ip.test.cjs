'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {edgeRegistrationIP}=require('./registration-ip.cjs');

test('registration attributes exactly one trusted-edge visitor and ignores unavailable address metadata',()=>{
  const edge={'cf-connecting-ip':['93.184.216.34']};
  const fromLocalEdge={socket:{remoteAddress:'::1'},headersDistinct:edge};
  assert.equal(edgeRegistrationIP(fromLocalEdge,new Set()),'93.184.216.34');
  assert.equal(edgeRegistrationIP(fromLocalEdge,new Set(['93.184.216.34'])),'');
  assert.equal(edgeRegistrationIP({...fromLocalEdge,headersDistinct:{}},new Set()),'');
  assert.equal(edgeRegistrationIP({...fromLocalEdge,headersDistinct:{'cf-connecting-ip':['10.3.4.5']}},new Set()),'');
  assert.equal(edgeRegistrationIP(null,new Set()),'');
});
