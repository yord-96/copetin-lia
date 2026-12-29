import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContractDocumentHtml } from './webBridge.js';

const deposit = { id:'a', type:'deposit', amountBs:668, createdAt:'2026-12-19T01:00:00Z',
  cashReceiptCode:'RC1', paymentMethod:'qr', paymentAccount:'Mercantil' };
const refund = { id:'b', type:'refund', amountBs:150, refundSource:'guarantee',
  cashReceiptCode:'RC2', createdAt:'2026-12-26' };
function title(economicLedger, cashMovements = []) {
  const contract = { id:'sample', contractCode:'4220', totals:{totalBs:1018, guaranteeBs:150}, items:[], economicLedger };
  const html = buildContractDocumentHtml({contract, rental:{items:[]}, deliveries:[], settings:{}, cashMovements});
  return html.match(/<section class="rc-title[^"]*">([\s\S]*?)<\/section>/)[1].replace(/\s+/g,' ');
}
test('el encabezado suma abonos sin duplicar la garantía apartada', () => {
  const html = title([deposit, {type:'guarantee',amountBs:150,sourceDepositId:'a'},
    {...deposit,id:'c',cashReceiptCode:'RC3',amountBs:500,createdAt:'2026-12-21',paymentMethod:'efectivo'}]);
  for (const value of ['Bs 668','+ 500','rc-ink-pair','18/12/26','QR MERCANTIL','21/12/26','Efectivo']) assert.ok(html.includes(value),value);
  assert.doesNotMatch(html,/Dejó a cuenta|rc-ink-refund|1.168,00/);
});
test('solo confirma devoluciones de garantía válidas', () => {
  assert.match(title([refund]),/Devuelta<br>26\/12\/26/);
  assert.doesNotMatch(title([{...refund,refundSource:'surplus'}]),/rc-ink-refund/);
  assert.doesNotMatch(title([{...refund,cashReceiptCode:''}]),/rc-ink-refund/);
  assert.doesNotMatch(title([refund],[{receiptCode:'RC2',receiptStatus:'anulado'}]),/rc-ink-refund/);
});

test('3977: cada abono conserva su flecha sin duplicar la garantía', () => {
  const payments = [100,148.5,250].map((amountBs,i) => ({
    ...deposit, id:String(i), amountBs, cashReceiptCode:'RC'+i,
    createdAt:i ? '2026-12-29' : '2026-12-07',
    paymentMethod:i === 1 ? 'qr' : 'efectivo', paymentAccount:i === 1 ? 'CIDRE' : '',
  }));
  const html = title([...payments,{type:'guarantee',amountBs:150,sourceDepositId:'2'}]);
  assert.equal(html.match(/<svg/g).length,3);
  assert.match(html,/07\/12\/26<br>Efectivo.*Bs 100.*29\/12\/26<br>QR CIDRE.*148,50.*29\/12\/26<br>Efectivo.*250/);
  assert.doesNotMatch(html,/Último|Total \(|rc-ink-refund/);
});
