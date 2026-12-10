import test,{after} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {eventDaysFixture,eventDaysState} from '../services/lincoln/fixtures/eventDays.js';
const directory=await fs.mkdtemp(path.join(os.tmpdir(),'lincoln-event-days-'));
process.env.LINCOLN_STATE_FILE=path.join(directory,'lincoln.json');process.env.APP_STATE_FILE=path.join(directory,'app.json');
const store=await import('./lincolnStateStore.js');after(()=>fs.rm(directory,{recursive:true,force:true}));
test('create and edit preserve daily proposals, recalculate totals and keep one advance receipt',async()=>{
  let snap=await store.getLincolnStateSnapshot();await store.replaceLincolnStateSnapshot({...snap.state,...eventDaysState()},snap.revision);snap=await store.getLincolnStateSnapshot();
  const payload=eventDaysFixture();delete payload.id;
  const created=await store.createLincolnRecord('events',payload,snap.revision,{id:'test',name:'Prueba'});snap=await store.getLincolnStateSnapshot();
  assert.equal(created.record.totalBs,24860);assert.equal(snap.state.payments.length,1);assert.equal(snap.state.receipts.length,1);assert.equal(snap.state.payments[0].amountBs,5000);
  const event=snap.state.events.find(row=>row.id===created.record.id),days=structuredClone(event.eventDays);days[1].pricingGroups[0].guestCount=60;
  await store.updateLincolnRecord('events',event.id,{eventDays:days,contractDocumentSnapshot:{...event.contractDocumentSnapshot,eventDays:days}},snap.revision);snap=await store.getLincolnStateSnapshot();
  assert.equal(snap.state.events[0].totalBs,25690);assert.equal(snap.state.events[0].eventDays[0].pricingGroups[0].guestCount,100);assert.equal(snap.state.payments.length,1);assert.equal(snap.state.receipts.length,1);
  const {getLincolnCommercialOverview}=await import('../services/lincoln/lincolnCommercialService.js');
  const overview=await getLincolnCommercialOverview({from:'2027-01-17',to:'2027-01-17'});
  assert.equal(overview.rows.length,1);assert.equal(overview.rows[0].totalBs,25690);assert.equal(overview.rows[0].eventDates.length,3);
  const before=await fs.readFile(process.env.LINCOLN_STATE_FILE,'utf8');
  await assert.rejects(store.createLincolnRecord('events',payload,snap.revision),error=>error.statusCode===409);
  assert.equal(await fs.readFile(process.env.LINCOLN_STATE_FILE,'utf8'),before,'conflicting dates do not partially save or charge');
});

test('converting a paid reservation keeps all dates under one contract and retry does not duplicate payment',async()=>{
  let snap=await store.getLincolnStateSnapshot();const payload=eventDaysFixture();delete payload.id;
  payload.eventDays=payload.eventDays.map(day=>({...day,eventDate:day.eventDate.replace('2027-01','2027-02')}));
  const reservation={id:'reservation',code:'RES-PRUEBA',status:'confirmed',clientName:'CLIENTE DE EJEMPLO',eventDate:'2027-02-15',roomId:'large',reservationPaymentBs:5000,guaranteeBs:700};
  await store.replaceLincolnStateSnapshot({...snap.state,...eventDaysState(),reservations:[reservation],payments:[],receipts:[],incomeEntries:[],economicLedgerEntries:[]},snap.revision);snap=await store.getLincolnStateSnapshot();
  const converted=await store.convertLincolnReservationToEvent(reservation.id,payload,snap.revision);snap=await store.getLincolnStateSnapshot();
  assert.equal(converted.record.eventDays.length,3);assert.equal(converted.record.totalBs,24860);assert.equal(snap.state.payments.length,1);assert.equal(snap.state.receipts.length,1);
  const retry=await store.convertLincolnReservationToEvent(reservation.id,payload,snap.revision);snap=await store.getLincolnStateSnapshot();
  assert.equal(retry.record.id,converted.record.id);assert.equal(snap.state.events.length,1);assert.equal(snap.state.payments.length,1);
});
