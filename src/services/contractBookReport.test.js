import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContractDocumentHtml } from './webBridge.js';
import { dailyAmountsFixture, dailyServicesFixture } from './webBridge.contractDailyAmounts.test.js';

test('book report keeps combo components, separates courtesy issues and preserves financial totals', () => {
  const items = [
    { itemId: 'chair', lineKey: 'chair', comboLineKey: 'package', itemName: 'SILLA', quantity: 10, unitPriceBs: 12, lineTotalBs: 120 },
    { itemId: 'cushion', lineKey: 'cushion', comboLineKey: 'package', itemName: 'COJIN', quantity: 10, unitPriceBs: 0, lineTotalBs: 0 },
    { itemId: 'glass', lineKey: 'paid', itemName: 'COPA', quantity: 35, unitPriceBs: 4, lineTotalBs: 140 },
    { itemId: 'glass', lineKey: 'courtesy', itemName: 'COPA CORTESIA', quantity: 5, unitPriceBs: 0, lineTotalBs: 0 },
  ];
  const html = buildContractDocumentHtml({ documentKind: 'book', deliveries: [], settings: {},
    contract: { contractCode: '1003', customerName: '<Cliente>', address: 'SALÓN <CENTRO>', items, totals: { guaranteeBs: 200, subtotalBs: 260, itemsSubtotalBs: 260, discountPercent: 15, discountBs: 39, deliveryFeeBs: 10, totalBs: 231 } },
    rental: { items, status: 'returned', returnReport: [{ itemId: 'glass', lineKey: 'paid', missingQty: 5, missingUnitChargeBs: 35, penaltyBs: 175 }] },
  });
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /size: Letter portrait/);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /&lt;Cliente&gt;/);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /DIRECCIÓN:<\/b> SALÓN &lt;CENTRO&gt;/);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /GARANTÍA \(SEPARADA DEL ALQUILER\)<\/th><td class="number">200,00/);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /SILLA/);
  assert.equal((html.match(/<td class="index">/g) || []).length, 4);
  assert.equal((html.match(/F5×35=175/g) || []).length, 1);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /TOTAL ALQUILER<\/th><td class="number">231,00/);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /TOTAL ALQUILER \+ REPOSICIÓN<\/th><td class="number">\s*406,00/);
});

test('book report retains every charged duration day', () => {
  const html = buildContractDocumentHtml({ ...dailyAmountsFixture(), documentKind: 'book' });
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /DIA 1: MULETON COCTELERO/);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /DIA 5: MULETON COCTELERO/);
  assert.equal((html.match(/<td class="index">/g) || []).length, 20);
  assert.match(html.replace(/\s+/g, ' ').replace(/>\s+</g, '><'), /TOTAL ALQUILER<\/th><td class="number">203,50/);
});

test('contract and quote book reports separate days, services and their subtotals', () => {
  for (const documentKind of ['book', 'book_quote']) {
    const fixture = dailyServicesFixture();
    fixture.contract.quoteCode = 'COT-03165';
    const html = buildContractDocumentHtml({ ...fixture, documentKind });
    const groups = html.split('class="book-day"').slice(1);
    assert.equal(groups.length, 12);
    groups.forEach((group, index) => {
      assert.match(group, new RegExp(`Dia ${index + 1} -`));
      assert.match(group, /SUBTOTAL Bs 360,00/);
      assert.equal([...group.matchAll(/SERVICIO: TRANSPORTE/g)].length, 1);
    });
    assert.match(html, documentKind === 'book_quote' ? /COTIZACION <b>COT-03165/ : /CONTRATO <b>3278/);
    assert.equal([...html.matchAll(/SERVICIO: TRANSPORTE/g)].length, 12);
    assert.match(html, /4\.320,00|4,320\.00/);
  }
});

test('4007 book keeps 10 yellow and 10 red chairs separate with the same quantities and total as the contract',()=>{
 const items=[{itemId:'yellow',itemName:'SILLA INFANTIL AMARILLO',quantity:10,unitPriceBs:6,lineTotalBs:60,comboLineKey:'package'},{itemId:'red',itemName:'SILLA INFANTIL ROJO',quantity:10,unitPriceBs:0,lineTotalBs:0,comboLineKey:'package'},{itemId:'table-yellow',itemName:'MESA INFANTIL AMARILLO',quantity:3,unitPriceBs:0,lineTotalBs:0,comboLineKey:'package'},{itemId:'table-red',itemName:'MESA INFANTIL ROJO',quantity:2,unitPriceBs:0,lineTotalBs:0,comboLineKey:'package'}];
 const fixture={contract:{contractCode:'4007',items,totals:{totalBs:60,itemsSubtotalBs:60}},rental:{items},settings:{},deliveries:[]};
 const html=buildContractDocumentHtml({...fixture,documentKind:'book'});
 assert.equal((html.match(/<td class="index">/g)||[]).length,4);
 const rows=[...html.matchAll(/<td class="description">([^<]*)<\/td>\s*<td class="number">([^<]*)<\/td>/g)];
 assert.deepEqual(rows.map(row=>[row[1],Number(row[2])]),items.map(row=>[row.itemName,row.quantity]));
 assert.equal(rows.filter(row=>row[1].startsWith('SILLA')).reduce((sum,row)=>sum+Number(row[2]),0),20);
 assert.match(html,/TOTAL ALQUILER<\/th>\s*<td class="number">60,00/);
});
