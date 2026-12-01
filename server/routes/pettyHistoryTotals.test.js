import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
test('history excludes deleted duplicate expenses from totals while preserving their audit rows and stable ledger order', async () => {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'petty-history-'));
 process.env.APP_STATE_FILE=path.join(dir,'state.json');process.env.APP_INTERNAL_KEY='history-test';let server;
 try {
 const {default:router}=await import('./state.js');const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');
 const base={cashBoxType:'PETTY_CASH',paymentMethod:'efectivo',createdAt:'2026-11-03T12:00:00Z'};
 const rows=[{...base,id:'income',amountBs:411584,cashLedgerSequence:1},{...base,id:'expense',amountBs:-407691.8,cashLedgerSequence:2},
 {...base,id:'duplicate29',amountBs:-29.5,cashLedgerSequence:3,deletedAt:'2026-11-30T02:34:15Z',deletionReason:'DUPLICIDAD DE GASTO'},
 {...base,id:'duplicate169',amountBs:-169,cashLedgerSequence:4,deletedAt:'2026-11-30T01:43:22Z',deletionReason:'DUPLICIDAD DEL GASTO'},
 {...base,id:'digital',amountBs:700,paymentMethod:'qr',paymentAccount:'BANCO FIE',cashLedgerSequence:5}];
 await replaceStateSnapshot({cashMovements:rows,settings:{},cashDebts:[],supplierLoans:[]},null);
 const original=JSON.stringify((await getStateSnapshot()).state);
 const app=express();app.use(router);server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const get=async params=>{const r=await fetch('http://127.0.0.1:'+server.address().port+'/__copetin_db/accounting/petty-sector?'+new URLSearchParams(params),{headers:{'X-App-Internal-Key':'history-test'}});assert.equal(r.status,200);return r.json()};
 const history=await get({sector:'history',channel:'cash',limit:2});
 assert.deepEqual(history.summary,{repositionsBs:411584,expensesBs:407691.8,netBs:3892.2,voidedCount:0,deletedCount:2});
 assert.equal(history.total,4);assert.equal(history.rows.length,2);assert.equal(history.hasMore,true);
 assert.deepEqual(history.rows.map(r=>r.id),['duplicate169','duplicate29']);
 assert.ok(history.rows.every(r=>r.deletedAt && r.fundCashBalanceBs==null));
 const next=await get({sector:'history',channel:'cash',offset:2,limit:2});assert.deepEqual(next.summary,history.summary);assert.equal(next.hasMore,false);
 assert.equal(next.rows.find(r=>r.id==='expense').fundCashBalanceBs,3892.2);
 const expenses=await get({sector:'expenses',channel:'cash'});assert.equal(expenses.rows.find(r=>r.id==='expense').fundCashBalanceBs,history.summary.netBs);
 const deleted=await get({sector:'history',channel:'cash',movement:'voided'});assert.equal(deleted.total,2);assert.equal(deleted.summary.netBs,0);
 const range=await get({sector:'history',channel:'cash',dateFrom:'2026-11-04'});assert.equal(range.total,0);assert.equal(range.summary.netBs,0);
 assert.equal(JSON.stringify((await getStateSnapshot()).state),original,'read-only queries must not change the ledger');
 } finally {if(server)await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true})}
});
