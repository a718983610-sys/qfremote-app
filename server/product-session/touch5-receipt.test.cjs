const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createReceiptMatcher}=require('./touch5-receipt.cjs');
const binding={account:'A',device:'D',session:'S',revision:'R'};
const pending={...binding,id:'1',action:'tap',deadline:110};
const reply={...binding,id:'1',action:'tap',status:'applied',editable:true};
const setup=(action='tap',allowed=true)=>{
 const p={...pending,action}; const r={...reply,action};
 return [p,r,createReceiptMatcher(p,{permits:()=>allowed,isTrusted:()=>true})];
};
test('只读或无授权默认拒绝',()=>assert.equal(createReceiptMatcher(pending)(reply,100).state,'unavailable'));
test('未验真的回执不弹键盘',()=>assert.equal(createReceiptMatcher(pending,{permits:()=>true})(reply,100).state,'unverified'));
test('匹配真实回执，只消费一次',()=>{
 const [p,r,m]=setup();assert.deepEqual(m(r,100),{state:'applied',openKeyboard:true});assert.equal(m(r,101).state,'consumed');
});
test('换设备、账号、会话、版本、动作及请求号均拒绝',()=>{
 for (const key of ['device','account','session','revision','action','id']){const [p,r,m]=setup();assert.equal(m({...r,[key]:'mismatch'},100).state,'unverified');}
});
test('只对已生效的点按可编辑回执打开键盘',()=>{
 for (const action of ['key','double','right','scroll','copy','paste']){const [p,r,m]=setup(action);assert.deepEqual(m(r,100),{state:'applied',openKeyboard:false});}
 const [p,r,m]=setup();assert.deepEqual(m({...r,status:'denied'},100),{state:'denied',openKeyboard:false});
});
test('复制、粘贴分别交给许可方判断，撤权立即拒绝',()=>{
 let active=true;const scopes=[];
 const policy={isTrusted:()=>true,permits:s=>(scopes.push(s),active&&s==='clipboard:read-host')};
 assert.equal(createReceiptMatcher({...pending,action:'copy'},policy)({...reply,action:'copy'},100).state,'applied');
 assert.equal(createReceiptMatcher({...pending,action:'paste'},policy)({...reply,action:'paste'},100).state,'unavailable');
 active=false;assert.equal(createReceiptMatcher({...pending,action:'copy'},policy)({...reply,action:'copy'},101).state,'unavailable');
 assert.deepEqual(scopes,['clipboard:read-host','clipboard:read-host','clipboard:write-host','clipboard:read-host']);
});
test('到期即超时，不能迟到恢复',()=>{const [p,r,m]=setup(); assert.equal(m(r,110).state,'timeout');assert.equal(m(r,105).state,'consumed');});
test('验真过程中撤权，不能返回成功',()=>{
 let active=true;
 const m=createReceiptMatcher(pending,{permits:()=>active,isTrusted:()=>{active=false;return true;}});
 assert.deepEqual(m({...reply},100),{state:'unavailable'});
 assert.equal(m({...reply},101).state,'consumed');
});
test('只使用验真前锁定的焦点状态',()=>{
 const m=createReceiptMatcher(pending,{permits:()=>true,isTrusted:r=>{r.editable=true;return true;}});
 assert.deepEqual(m({...reply,editable:false},100),{state:'applied',openKeyboard:false});
});
