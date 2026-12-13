'use strict';
const fs=require('fs'),assert=require('assert'),path=require('path');
const doc=fs.readFileSync(path.join(__dirname,'../lock-v2/GATES-11.md'),'utf8');
for(let i=1;i<=11;i++) assert(doc.includes('GATE-'+String(i).padStart(2,'0')),'gate '+i);
assert(doc.includes('PL-P2')&&doc.includes('NOT_RUN'));
assert(!/GATE-11[^\n]*PASS/.test(doc),'physical gate must not claim PASS');
console.log('lock-v2-gates-ledger PASS');
