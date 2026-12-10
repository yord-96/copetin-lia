import test from 'node:test';
import assert from 'node:assert/strict';
import { selectContractPaymentMovements, reconcileContractDocumentPayments } from './contractDocumentPayments.js';

test('indexed candidates retain legacy, voided, explicit ledger links and replacement receipts in original order', () => {
  const contract = {id:'c',contractCode:'12',economicLedger:[{id:'d',type:'deposit',amountBs:100,cashMovementId:'old'}]};
  const rows = [
    {id:'foreign',linkedContractId:'other'},
    {id:'text',description:'Contrato 12',amountBs:5},
    {id:'old',linkedContractId:'other',voidedAt:'2026-01-01',replacedByMovementId:'replacement'},
    {id:'replacement',linkedContractId:'c',replacementOfMovementId:'old',amountBs:100,cashBoxType:'BIG_CASH',type:'abono'},
    {id:'rental',linkedRentalId:'r'},
    {id:'order',orderCode:'os-1'},
    {id:'wrong',linkedContractId:'other',orderCode:'os-1'},
  ];
  assert.deepEqual(selectContractPaymentMovements(contract,{id:'r',orderCode:'OS-1'},rows).map(row=>row.id),
    ['text','old','replacement','rental','order','wrong']);
  const result = reconcileContractDocumentPayments(contract,{id:'r',orderCode:'OS-1'},rows);
  assert.equal(result.receivedBs,100);
  assert.deepEqual(reconcileContractDocumentPayments(contract,{id:'r',orderCode:'OS-1'},
    selectContractPaymentMovements(contract,{id:'r',orderCode:'OS-1'},rows)),result);
  assert.equal(rows[2].voidedAt,'2026-01-01');
});

test('immutable movement update invalidates lookup and keeps contracts with reused codes separate', () => {
  const contract={id:'active',contractCode:'12',economicLedger:[]};
  const receipt={id:'one',linkedContractId:'active',cashBoxType:'BIG_CASH',type:'abono',amountBs:10};
  const rows=[receipt,{...receipt,id:'old',linkedContractId:'deleted',contractCode:'12',amountBs:900}];
  assert.equal(reconcileContractDocumentPayments(contract,null,selectContractPaymentMovements(contract,null,rows)).receivedBs,10);
  const updated=[{...receipt,amountBs:20},rows[1]];
  assert.equal(reconcileContractDocumentPayments(contract,null,selectContractPaymentMovements(contract,null,updated)).receivedBs,20);
});


test('thousands of unrelated structured receipts are excluded before reconciliation', () => {
  const contract={id:'selected',economicLedger:[]};
  const rows=Array.from({length:5000},(_,i)=>({id: `foreign-${i}`,linkedContractId: `contract-${i}`,cashBoxType:'BIG_CASH',type:'abono',amountBs:100}));
  rows.push({id:'selected-receipt',linkedContractId:'selected',cashBoxType:'BIG_CASH',type:'abono',amountBs:25});
  const candidates=selectContractPaymentMovements(contract,null,rows);
  assert.equal(candidates.length,1);
  assert.deepEqual(reconcileContractDocumentPayments(contract,null,candidates),reconcileContractDocumentPayments(contract,null,rows));
});
