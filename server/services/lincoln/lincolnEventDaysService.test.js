import test from 'node:test';import assert from 'node:assert/strict';
import {eventDaysFixture,eventDaysState} from './fixtures/eventDays.js';
import {normalizeOrganizerEvent} from './lincolnOrganizerService.js';
import {getLincolnReservationAvailability} from './lincolnReservationService.js';
import {buildLincolnAgendaItems} from './lincolnAgendaService.js';
import {normalizeLincolnContractDocument,buildLincolnContractDocumentHtml} from './lincolnContractDocumentService.js';
import {captureLincolnEventDay,syncLincolnEventDay,lincolnMultiDayTotals} from '../../../shared/lincolnEventDays.js';

test('three independent packages, mixed groups and scoped extras are recalculated, with one common advance and guarantee',()=>{
  const source=eventDaysFixture(),before=structuredClone(source);const event=normalizeOrganizerEvent(source,eventDaysState());
  assert.equal(event.totalBs,24860);assert.equal(event.guestCount,100);assert.deepEqual(source,before);
  assert.deepEqual(event.contractDocumentSnapshot.totals,{baseBs:25300,extrasBs:500,discountBs:940,grossBs:25800,totalBs:24860,guestCount:100,balanceBs:19860,guaranteePendingBs:700,totalPendingBs:20560});
  const doc=normalizeLincolnContractDocument({...event,documentPayments:[{type:'advance',amountBs:5000,date:'2026-12-10',receiptCode:'RC-PRUEBA'}]});
  assert.equal(doc.totals.totalBs,24860);assert.equal(doc.totals.balanceBs,19860);assert.equal(doc.eventDays[1].pricingGroups[0].guestCount,50);
  const html=buildLincolnContractDocumentHtml({event});
  assert.equal((html.match(/<section class="event-day-costs">/g)||[]).length,3);
  for(const text of ['Almuerzo servido','Música en vivo','Servicio personalizado','PAQUETE COBRE','ALMUERZO','PAQUETE MIXTO'])assert.ok(html.includes(text));
  assert.doesNotMatch(html,/Servicio desmarcado|Editando día|selección por día|Día 1|Día 2/);
});

test('each date blocks its room in agenda, including the third date; editing excludes the same event',()=>{
  const state=eventDaysState(),event=normalizeOrganizerEvent(eventDaysFixture(),state);state.events=[event];
  const items=buildLincolnAgendaItems(state);assert.equal(items.length,3);assert.equal(new Set(items.map(row=>row.key)).size,3);
  assert.equal(getLincolnReservationAvailability(state,{eventDate:'2027-01-17',roomId:'large'}).isRoomFree,false);
  assert.equal(getLincolnReservationAvailability(state,{eventDate:'2027-01-16',roomId:'large'}).isRoomFree,true);
  assert.equal(normalizeOrganizerEvent(event,state,{excludeEventId:event.id}).totalBs,24860);
  assert.throws(()=>normalizeOrganizerEvent(eventDaysFixture(),state),error=>error.statusCode===409);
});

test('invalid or duplicate dates, guests, extras, IDs and prices are rejected on any day',()=>{
  const cases=[d=>d.eventDays[2].eventDate='2027-02-30',d=>d.eventDays[2].eventDate='2027-01-15',d=>d.eventDays[1].pricingGroups[0].guestCount=-1,d=>d.eventDays[1].extras[0].unitCostBs=-1,d=>d.eventDays[1].id='first',d=>d.eventDays[1].discountPercent=101,d=>d.eventDays[1].roomId='missing'];
  for(const mutate of cases){const source=eventDaysFixture();mutate(source);assert.throws(()=>normalizeOrganizerEvent(source,eventDaysState()),error=>error.code==='LINCOLN_EVENT_DAYS_INVALID');}
});

test('day edits preserve other days and copying nested data does not share references',()=>{
  const source=eventDaysFixture();const initial={...source.contractDocumentSnapshot,...source.eventDays[1],eventDays:source.eventDays};
  const updated=syncLincolnEventDay(initial,current=>({...current,pricingGroups:current.pricingGroups.map(group=>({...group,guestCount:60})),advanceBs:6000}),1);
  assert.equal(updated.eventDays[0].pricingGroups[0].guestCount,100);assert.equal(updated.eventDays[1].pricingGroups[0].guestCount,60);assert.equal(initial.eventDays[1].pricingGroups[0].guestCount,50);
  assert.equal(lincolnMultiDayTotals(updated).totalBs,25690);assert.equal(updated.advanceBs,6000);
  const copy=captureLincolnEventDay(updated.eventDays[1],'copy');copy.extras[0].unitCostBs=20;assert.equal(updated.eventDays[1].extras[0].unitCostBs,3);
});

test('dates are stored chronologically so the main date and payment deadline refer to the first event',()=>{
  const source=eventDaysFixture();source.eventDays.reverse();const event=normalizeOrganizerEvent(source,eventDaysState());
  assert.equal(event.eventDate,'2027-01-15');assert.deepEqual(event.eventDays.map(day=>day.id),['first','second','third']);assert.equal(event.totalBs,24860);
});
