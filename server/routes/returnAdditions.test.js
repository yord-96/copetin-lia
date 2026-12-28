import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {pendingReturnItems,addedAfterReturn} from '../../src/utils/returnAdditions.js';

const line = (id,quantity) => ({itemId:id,itemName:id,lineKey:id,quantity,unitPriceBs:10,lineTotalBs:10*quantity});
const original = {itemId:'chair',lineKey:'chair',itemName:'chair',returnedQty:3,damagedQty:0,missingQty:1,penaltyBs:10,damageNote:'Anterior'};
const closed = {id:'r',contractId:'c',contractCode:'3157',orderCode:'OS-01774',status:'returned',
  returnedAt:'2026-12-26T15:00:00Z',items:[line('chair',4)],returnReport:[original],
  operational:{inventoryStatus:'devuelto',inventoryReturnedByName:'Almacén',returnReview:{status:'issues',note:'Falta anterior'}},
  penaltiesBs:10,returnSettlement:{penaltiesBs:10,pendingCollectionBs:10},payment:{paidAtRentalBs:40}};

test('reconstruye solo diferencias pendientes y conserva el autor de cada ampliación',()=>{
 const rental=structuredClone(closed);
 rental.items=[line('chair',5),line('cup',3)];
 rental.operational.revisionAlert={active:true,changedByName:'Ana',changedAt:'a'};
 assert.deepEqual(pendingReturnItems(rental).map(l=>l.quantity),[1,3]);
 const next=addedAfterReturn(rental,[line('cup',5),line('chair',4)],{changedByName:'Juan',changedAt:'b'});
 assert.equal(next.length,1);
 assert.deepEqual(next[0].changes.map(c=>[c.changedByName,c.quantity]),[['Ana',3],['Juan',2]]);
});

test('edición y recepción complementaria conservan faltantes, marcas y existencias previas', async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'copetin-additions-'));
 process.env.APP_STATE_FILE=path.join(dir,'state.json');
 process.env.APP_INTERNAL_KEY='test-additions';
 const {default:router}=await import('./contractTransactions.js');
 const {default:stateRouter}=await import('./state.js');
 const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');
 const items=['chair','cup','table'].map(id=>({id,name:id,availableStock:20,totalStock:20,rentalPriceBs:10}));
 await replaceStateSnapshot({items,settings:{},clients:[],cashMovements:[],deliveries:[],inventoryMovements:[],
  contracts:[{id:'c',rentalId:'r',contractCode:'3157',orderCode:'OS-01774',status:'aprobado',items:closed.items,
  eventDate:'2026-12-26',deliveryDate:'2026-12-24',pickupDate:'2026-12-26',deliveryWindowStart:'08:00',deliveryWindowEnd:'10:00',
  pickupWindowStart:'11:00',pickupWindowEnd:'22:00',payment:{paidAtApprovalBs:40},totals:{totalBs:40}}],rentals:[structuredClone(closed)]},null);
 const app=express();app.use(express.json());app.use(router);app.use(stateRouter);
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 t.after(async()=>{server.close();await fs.rm(dir,{recursive:true,force:true})});
 const call=async(url,method,body,status=200)=>{
  const res=await fetch('http://127.0.0.1:'+server.address().port+'/__copetin_db/'+url,{method,headers:{'Content-Type':'application/json','X-App-Internal-Key':'test-additions'},body:JSON.stringify(body)});
  const data=await res.json();assert.equal(res.status,status,data.error);return data;
 };
 const changed=await call('contracts/c/update','PUT',{contract:{id:'c',updatedByName:'Ana',items:[line('chair',4),line('cup',2),line('table',1)]}});
 const rental=changed.rental;
 const pending=pendingReturnItems(rental);
 assert.deepEqual(pending.map(l=>l.itemId),['cup','table']);
 assert.equal(pending[0].changes[0].changedByName,'Ana');
 const overview=async()=>(await call('orders/mobile-overview','GET')).overview.rentals[0].operational;
 assert.equal((await overview()).revisionAlert.active,true);
 assert.equal((await overview()).inventoryStatus,'devuelto');
 const payload={rentalId:'r',userName:'Revisor',regularizeRevision:rental.operational.revisionAlert.changedAt,
  returnedItems:pending.map((l,i)=>({...l,returnedQty:1,damagedQty:0,missingQty:i?0:1,damageNote:'Nueva falta',missingUnitChargeBs:15}))};
 const submit=(p,status)=>call('rentals/register-return','POST',p,status);
 await submit({...payload,regularizeRevision:'stale'},409);
 await submit({...payload,returnedItems:[payload.returnedItems[0],original]},409);
 const result=await submit(payload,200);
 assert.deepEqual(result.rental.returnReport[0],original);
 assert.equal(result.rental.returnReport.length,3);
 assert.equal(result.rental.returnedAt,closed.returnedAt);
 assert.equal(result.rental.operational.returnReview.note,'Falta anterior');
 assert.equal(result.rental.penaltiesBs,25);
 assert.equal((await overview()).revisionAlert,null);
 await submit(payload,409);
 const {state}=await getStateSnapshot();
 assert.deepEqual(state.items.map(i=>i.totalStock),[20,19,20]);
 assert.deepEqual(state.items.map(i=>i.availableStock),[20,19,20]);
 assert.equal(state.inventoryMovements.length,1);
 assert.equal(state.cashMovements.length,0);
});

test('aumentar la misma línea conserva la falta original y suma solo lo recibido después', async()=>{
 const {regularizeReturn}=await import('../../src/utils/returnAdditions.js');
 const {contractDocumentMovement}=await import('../../src/utils/contractDocumentMovement.js');
 const {consolidateReturnIssueLines}=await import('../../src/utils/returnIssues.js');
 const rental=structuredClone(closed);
 const next=[line('chair',7)];
 rental.operational.revisionAlert={active:true,changedAt:'change',additions:addedAfterReturn(rental,next,{changedByName:'Ana',changedAt:'change'})};
 rental.items=next;
 const additions=pendingReturnItems(rental);
 assert.equal(additions[0].quantity,3);
 const stock={id:'chair',totalStock:19,availableStock:18};
 regularizeReturn({items:[stock]},rental,{regularizeRevision:'change',returnedItems:[{...additions[0],returnedQty:2,missingQty:1,damagedQty:0,missingUnitChargeBs:12,damageNote:'segunda falta'}]},id=>id+'-new');
 assert.deepEqual(rental.returnReport[0],original);
 assert.equal(consolidateReturnIssueLines(rental.returnReport).reduce((n,r)=>n+r.missingQty,0),2);
 assert.equal(contractDocumentMovement(next[0],rental).returnedQty,5);
 assert.equal(stock.totalStock,18);
 assert.equal(stock.availableStock,17);
 assert.equal(rental.penaltiesBs,22);
 assert.deepEqual(pendingReturnItems(rental),[]);
});
