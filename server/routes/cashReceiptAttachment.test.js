import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import express from 'express';
test('cash receipt image/PDF uploads stay outside the state; save, reopen, preserve and unlink the attachment',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cash-receipt-'));process.env.APP_STATE_FILE=path.join(dir,'state.json');process.env.CASH_RECEIPT_UPLOAD_DIR=path.join(dir,'uploads');process.env.APP_INTERNAL_KEY='receipt-test';let server;
 try{const {default:uploads}=await import('./uploads.js');const {default:stateRouter}=await import('./state.js');const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');
 await replaceStateSnapshot({settings:{},users:[],cashMovements:[{id:'fund',cashBoxType:'PETTY_CASH',paymentMethod:'efectivo',amountBs:500,createdAt:'2026-11-01T12:00:00Z'}],cashSessions:[{id:"session",cashBoxType:"PETTY_CASH",status:"open",openedAt:"2026-11-01T12:00:00Z"}],cashDebts:[],supplierLoans:[]},null);
 const app=express();app.use(uploads);app.use(express.json());app.use(stateRouter);app.use((e,q,r,n)=>{void n;r.status(e.statusCode||e.status||500).json({error:e.message})});server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 const pdf=Buffer.from('%PDF-1.7\nReceipt fixture\n%%EOF');
 const upload=(bytes,type='application/pdf',key='receipt-test')=>fetch(base+'/api/uploads/cash-receipts',{method:'POST',headers:{'X-App-Internal-Key':key,'Content-Type':type,'X-Original-Filename':'recibo.pdf'},body:bytes});
 assert.equal((await upload(pdf,'application/pdf','wrong')).status,403);assert.equal((await upload(Buffer.from('fake'),'application/pdf')).status,400);assert.equal((await upload(pdf,'image/png')).status,400);assert.equal((await upload(Buffer.alloc(8*1024*1024+1))).status,413);
 const response=await upload(pdf);assert.equal(response.status,201);const {attachment}=await response.json();assert.equal(attachment.mimeType,'application/pdf');assert.ok(JSON.stringify(attachment).length<500);assert.deepEqual(Buffer.from(await (await fetch(base+attachment.url)).arrayBuffer()),pdf);
 const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('fixture')]);assert.equal((await upload(png,'image/png')).status,201);
 const send=async(route,method,payload)=>{const res=await fetch(base+'/__copetin_db'+route,{method,headers:{'Content-Type':'application/json','X-App-Internal-Key':'receipt-test'},body:JSON.stringify(payload)});assert.equal(res.status,200,await res.clone().text());return res.json()};
 const created=await send('/cash/movement','POST',{type:'egreso',cashBoxType:'PETTY_CASH',amountBs:20,description:'Pago con comprobante',paymentMethod:'efectivo',category:'varios',receiptAttachment:{...attachment,url:'https://wrong.example/file'}});
 assert.equal(created.movement.receiptAttachment.url,attachment.url);const id=created.movement.id;
 let edit=await send('/cash/petty-expense/'+id,'PATCH',{amountBs:21,description:'Monto corregido'});assert.deepEqual(edit.movement.receiptAttachment,created.movement.receiptAttachment);
 const history=await(await fetch(base+'/__copetin_db/accounting/petty-sector?sector=expenses&channel=cash',{headers:{'X-App-Internal-Key':'receipt-test'}})).json();assert.deepEqual(history.rows.find(r=>r.id===id).receiptAttachment,created.movement.receiptAttachment);
 assert.ok(!JSON.stringify((await getStateSnapshot()).state).includes(pdf.toString('base64')));
 edit=await send('/cash/petty-expense/'+id,'PATCH',{amountBs:21,description:'Sin adjunto',receiptAttachment:null});assert.equal(edit.movement.receiptAttachment,null);
 }finally{if(server)await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true});}
});
