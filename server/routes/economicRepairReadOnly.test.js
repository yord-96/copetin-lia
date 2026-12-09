import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import express from 'express';
test('legacy economic repair does not write unchanged state and real repairs remain durable',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'economic-repair-'));process.env.APP_STATE_FILE=path.join(root,'state.json');process.env.APP_INTERNAL_KEY='repair-test';
 const {default:router}=await import('./state.js');const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');
 const modern=[{id:'p',type:'deposit',amountBs:350,cashMovementId:'m'},{id:'g',type:'guarantee',amountBs:150,cashReceiptCode:'RC-1'},{id:'n',type:'note',note:'historial'}];
 await replaceStateSnapshot({contracts:[{id:'normal',contractCode:'4024',economicLedger:modern},{id:'legacy',createdAt:'2026-01-01',economicLedgerUpdatedAt:'2026-12-09',economicLedger:[{id:'initial-payment-legacy',type:'deposit',amountBs:10},{id:'validated-guarantee-legacy',type:'guarantee',amountBs:10},...modern]}],cashMovements:[],systemAuditLog:[]},null);
 const app=express();app.use(express.json());app.use(router);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{const request=async id=>{const res=await fetch('http://127.0.0.1:'+server.address().port+'/__copetin_db/contracts/'+id+'/economic-ledger/repair-legacy-reset',{method:'POST',headers:{'X-App-Internal-Key':'repair-test','Content-Type':'application/json'},body:'{}'});assert.equal(res.status,200);return res.json();};
 const before=await getStateSnapshot();const bytes=await fs.readFile(process.env.APP_STATE_FILE);for(let i=0;i<3;i++){const result=await request('normal');assert.equal(result.repaired,false);assert.equal(result.revision,before.revision);}assert.deepEqual(await fs.readFile(process.env.APP_STATE_FILE),bytes);
 assert.equal((await request('legacy')).repaired,true);const after=await getStateSnapshot();assert.equal(after.state.contracts[1].economicLedger.length,3);assert.equal(after.state.systemAuditLog.length,1);assert.equal((await request('legacy')).repaired,false);assert.equal((await getStateSnapshot()).revision,after.revision);
 }finally{await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});}
});
