import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContractDocumentHtml } from './webBridge.js';
export const comboFixture = (discount = 0) => {
  const items = [14, 4, 30, 44, 23].map((quantity, index) => ({
    itemId: `item-${index}`, lineKey: `line-${index}`, itemName: index === 0 ? 'SILLA AMARILLA' : index === 4 ? 'MESA INFANTIL' : `SILLA COLOR ${index}`,
    quantity, unitPriceBs: index === 0 ? 13 : 0, lineTotalBs: index === 0 ? 299 * (1 - discount / 100) : 0,
    comboId: 'combo', comboLineKey: 'group', comboName: 'MESITA + SILLA INFANTIL', comboQuantity: 23,
    comboPricingRole: index === 0 ? 'price' : 'component', discountPercent: index === 0 ? discount : 0,
  }));
  items.push({ itemId: 'other', itemName: 'ITEM SEPARADO', quantity: 2, unitPriceBs: 5, lineTotalBs: 10 });
  return { paperSize: 'oficio', contract: { contractCode: 'TEST', customerName: 'PRUEBA', items, totals: { totalBs: 299 * (1 - discount / 100) + 10 } }, rental: {}, deliveries: [], settings: {} };
};
test('package price is separate from component quantities, including discounts', () => {
  for (const discount of [0, 10]) {
    const html = buildContractDocumentHtml({...comboFixture(discount), documentKind: 'quote'});
    assert.equal((html.match(/class="rc-combo-price-row"/g) || []).length, 1);
    const header = html.match(/<tr class="rc-combo-price-row">[\s\S]*?<\/tr>/)[0];
    assert.match(header, /MESITA \+ SILLA INFANTIL/);
    assert.match(header, /<td class="num">23<\/td>/);
    assert.ok(header.includes(discount ? '269,10' : '299,00'));
    assert.ok(header.includes(discount ? '11,70' : '13,00'));
    const chair = html.match(/<tr class="rc-cat-[^"]*">[\s\S]*?SILLA AMARILLA[\s\S]*?<\/tr>/)[0];
    assert.match(chair, /<td class="num">14<\/td>/);
    assert.match(chair, /<td class="num">Incluido<\/td>/);
    assert.equal(chair.includes(discount ? '269,10' : '299,00'), false);
    assert.match(html, /ITEM SEPARADO/);
  }
});

// Quotes retain their current package presentation; only printed contracts change.
test('only contract printing removes combo headers and puts the full price on one physical component',()=>{
 for(const discount of [0,10]){
  const fixture=comboFixture(discount);fixture.contract.items[0].observation='COMBO: MESITA + SILLA INFANTIL\nEntregar por la mañana';const before=structuredClone(fixture);
  const html=buildContractDocumentHtml(fixture);
  assert.doesNotMatch(html,/class="rc-combo-price-row"/);assert.doesNotMatch(html,/Precio por combo; componentes incluidos abajo/);
  assert.doesNotMatch(html,/Combo: MESITA|COMBO: MESITA/);assert.match(html,/Entregar por la mañana/);
  const chair=html.match(/<tr class="rc-cat-[^"]*">[\s\S]*?SILLA AMARILLA[\s\S]*?<\/tr>/)[0];assert.match(chair,/<td class="num">14<\/td>/);assert.ok(chair.includes(discount?'269,10':'299,00'));
  assert.doesNotMatch(html,/>Incluido</);assert.match(html,/ITEM SEPARADO/);assert.deepEqual(fixture,before);
 }
});
