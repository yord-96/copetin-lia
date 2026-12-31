import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionGroups,collectionReport} from './collectionReport.js';
test('Cobro por cliente y suma de saldos en centavos',()=>{
  const rows=[10763.55,4425.65,3778.25,2547.37,1049.33,580].map((dueBs,i)=>({
    id:i,contractCode:i===1?'4206/25':String(i+1),customerName:i<2?'Daniela':'Daniela, Jardín',customerPhone:'123',
    status:'aprobado',dueBs,address:'<script>test</script>',economicInternalNotes:['confidencial']
  }));
  const groups=collectionGroups([...rows,...[{dueBs:0},{status:'anulado'},{status:'pendiente'},{customerCreditBs:12},{cancellationSettlement:true}].map(change=>({...rows[0],...change}))]);
  assert.equal(groups.length,2);
  assert.equal(groups[0].total,1518920);
  assert.equal(groups[1].total,795495);
  const books=new Map(rows.map(r=>[r,{totalBs:r.dueBs,rows:[]}]));
  const {html}=collectionReport(groups,'2026-12-21','2027-01-03',books);
  assert.match(html,/23\.144,15/);
  assert.match(html,/<svg viewBox=/);
  assert.doesNotMatch(html,/<img |logocontrato/);
  assert.match(html,/4206\/25/);
  assert.doesNotMatch(html,/confidencial|<script>/);
  assert.doesNotMatch(collectionReport([groups[0]],'','',books).html,/Jardín/);
});
import {buildContractDocumentHtml} from '../services/webBridge.js';
test('Detalle para libro, abono parcial y reposición cubierta parcialmente',()=>{
  const items=[{itemId:'glass',lineKey:'g',itemName:'COPA',quantity:10,unitPriceBs:4,lineTotalBs:40}];
  const contract={contractCode:'2853',status:'aprobado',customerName:'Ensueño',items,totals:{totalBs:40,subtotalBs:40,itemsSubtotalBs:40},dueBs:30,damageChargeBs:130,damagePendingBs:80};
  const rental={items,status:'returned',returnReport:[{itemId:'glass',lineKey:'g',missingQty:2,missingUnitChargeBs:65,penaltyBs:130}]};
  const book=buildContractDocumentHtml({contract,rental,documentKind:'book',bookOutput:'data',settings:{},deliveries:[]});
  const report=()=>collectionReport(collectionGroups([contract]),'','',new Map([[contract,book]])).html;
  const html=report();
  assert.match(html,/COPA · Faltante<\/td><td>2<\/td><td>65,00<\/td><td>130,00/);
  assert.match(html,/-50,00/);
  assert.match(html,/-10,00/);
  assert.match(html,/TOTAL A CANCELAR \(Bs\)<\/td><td>110,00/);
  contract.dueBs=0;
  assert.match(report(),/TOTAL A CANCELAR \(Bs\)<\/td><td>80,00/);
  contract.damagePendingBs=0;
  assert.equal(collectionGroups([contract]).length,0);
});

import {contractPendingAfterEdit} from './receivables.js';
test('un saldo anterior a la edición no bloquea el cobro si la orden y los ítems coinciden',()=>{
  const contract={id:'c',rentalId:'r',contractCode:'1225',status:'aprobado',payment:{pendingPaymentBs:10750,pendingBs:8494.05}};
  const rental={id:'r',contractId:'c',payment:{pendingPaymentBs:8494.05}};
  const dueBs=contractPendingAfterEdit(contract,rental,8494.05,0);
  assert.equal(dueBs,8494.05);
  const row={...contract,dueBs};
  const book={totalBs:8494.05,discountBs:1498.95,rows:[{name:'Artículos',quantity:1,totalBs:9993,unitPriceBs:9993}]};
  const render=()=>collectionReport(collectionGroups([row]),'','',new Map([[row,book]])).html;
  assert.match(render(),/TOTAL A CANCELAR \(Bs\)<\/td><td>8\.494,05/);
  assert.equal(contract.payment.pendingPaymentBs,10750);
  assert.equal(contractPendingAfterEdit(contract,rental,8494.05,1000),10750);
  assert.equal(contractPendingAfterEdit(contract,{...rental,id:'other'},8494.05,0),10750);
  assert.equal(contractPendingAfterEdit(contract,null,8494.05,0),10750);
  assert.equal(contractPendingAfterEdit({payment:{pendingPaymentBs:0}},rental,8494.05,0),0);
  row.dueBs=10750;
  assert.throws(render,/Revisa el saldo/);
});
