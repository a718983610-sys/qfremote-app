const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {createPayLedger}=require('../pay-ledger');
function ledger(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-csv-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return createPayLedger({dir});}
const header='交易单号,金额(元),交易时间,交易对方,收/支,当前状态\n';
test('S05 incomplete bill headers never import payments',t=>{const out=ledger(t).importBillCsv('交易单号,金额(元),交易时间\nSYNTHETIC,2,2026-11-01 10:11:25');assert.equal(out.ok,false);assert.equal(out.imported,0);});
for(const [direction,status,expected] of [['收入','支付成功',1],['','支付成功',0],['收入','',0],['支出','支付成功',0],['收入','已退款',0],['收入','未知成功',0]])test('S05 requires explicit settled income '+direction+'/'+status,t=>{const out=ledger(t).importBillCsv(header+'SYNTHETIC,2,2026-11-01 10:11:25,买家,'+direction+','+status);assert.equal(out.imported,expected);});
