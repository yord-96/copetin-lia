import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContractDocumentHtml } from './webBridge.js';

export function bookEconomicFixture() {
  const items = [['MANTEL ARRUGADO / GUINDO',2,20],['CANCAN GUINDO',1,40],['MANTEL MIL HOJAS / BLANCO',2,35],['SILLA VERSALLES / DORADAS',8,10],['COJINES DORADO',8,0]].map(([itemName,quantity,unitPriceBs],i)=>({itemId:String(i),itemName,quantity,unitPriceBs,lineTotalBs:quantity*unitPriceBs}));
  return {documentKind:'book',deliveries:[],settings:{},contract:{contractCode:'3983',customerName:'TELMA SILES, EVENTOS VICTORIA',eventDate:'2026-12-12',address:'CLIENTE RECOJE',items,totals:{totalBs:230,itemsSubtotalBs:230,guaranteeBs:100},economicLedger:[
    {id:'p',type:'deposit',amountBs:300,contractAllocationBs:200,guaranteeAllocationBs:100,isCashRegistered:true,cashReceiptCode:'RC-15606',createdAt:'2026-12-08T20:49:00Z',note:'PRIMER PAGO',createdByName:'RESPONSABLE'},
    {id:'g',type:'guarantee',amountBs:100,sourceDepositId:'p',createdAt:'2026-12-08T20:49:01Z',note:'DEL DEPÓSITO SE APARTARON Bs 100 COMO GARANTÍA'},
    {id:'void',type:'deposit',amountBs:999,deletedAt:'2026-12-08',note:'ANULADO NO MOSTRAR'},
  ]},rental:{items,totals:{totalBs:230}}};
}

test('book shares contract balances, separates guarantee and excludes void movements without mutations',()=>{
  const fixture=bookEconomicFixture();const before=structuredClone(fixture);
  const data=buildContractDocumentHtml({...fixture,bookOutput:'data'});
  assert.equal(data.economic.servicePaidBs,200);
  assert.equal(data.economic.servicePendingBs,30);
  assert.equal(data.economic.guaranteePaidBs,100);
  assert.equal(data.economic.guaranteePendingBs,0);
  assert.equal(data.economic.totalPendingBs,30);
  assert.equal(data.economic.movements.length,2);
  const html=buildContractDocumentHtml(fixture);
  assert.match(html,/ESTADO ECONÓMICO DEL CONTRATO/);assert.match(html,/RC-15606/);
  assert.match(html,/Incluye Bs 100,00 de garantía/);
  assert.doesNotMatch(html,/DINERO SEPARADO|ANULADO NO MOSTRAR/);
  assert.match(html,/Sin dato/);
  assert.match(html,/Por cobrar · Servicio Bs 30,00/);
  assert.deepEqual(fixture,before);
  fixture.contract.economicLedger.push(...Array.from({length:9},(_,i)=>({id:'note'+i,type:'note',note:'NOTA '+i,createdAt:'2026-12-09T12:00:00Z'})));
  assert.match(buildContractDocumentHtml(fixture),/NOTA 8/);
});

test('book shows the receipt channel, including bank, without changing balances', () => {
  const fixture = bookEconomicFixture();
  fixture.contract.economicLedger[0].paymentMethod = 'efectivo';
  assert.match(buildContractDocumentHtml(fixture), /Efectivo/);
  for (const bank of ['CIDRE', 'MERCANTIL']) {
    fixture.cashMovements = [{id:'m', receiptCode:'RC-15606', paymentMethod:'qr', paymentAccount:bank}];
    const html = buildContractDocumentHtml(fixture);
    assert.ok(html.includes('QR ' + bank));
    assert.doesNotMatch(html, /Efectivo/);
    assert.match(html, /Por cobrar · Servicio Bs 30,00/);
  }
});

test('fully paid book shows one payment including its guarantee, without empty balances', () => {
  const fixture = bookEconomicFixture();
  Object.assign(fixture.contract.economicLedger[0], { amountBs:330, contractAllocationBs:230, paymentMethod:'qr', paymentAccount:'MERCANTIL' });
  const html = buildContractDocumentHtml(fixture).split('<section class="book-economic">')[1];
  assert.match(html, /PAGADO/);
  assert.match(html, /QR MERCANTIL/);
  assert.match(html, /330,00/);
  assert.doesNotMatch(html, /Por cobrar|DINERO SEPARADO/);
});
