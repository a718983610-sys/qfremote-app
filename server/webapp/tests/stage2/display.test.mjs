import test from 'node:test';
import assert from 'node:assert/strict';
import {businessRows} from '../../stage2-display.mjs';
test('product post envelope projects main post then replies, not response metadata',()=>{
 const post={id:'p1',title:'主题'},reply={id:'r1',body:'回复'};
 assert.deepEqual(businessRows('post',{ok:true,post,replies:[reply],meta:'unused'}),[post,reply]);
 assert.deepEqual(businessRows('post',{post}),[post]);
});
test('boards and empty orders retain their distinct envelopes',()=>{
 assert.deepEqual(businessRows('forum',{boards:[{key:'help'}]}),[{key:'help'}]);
 assert.deepEqual(businessRows('orders',{orders:[]}),[]);
});
