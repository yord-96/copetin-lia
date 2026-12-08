import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOrdersItemsReport} from './ordersItemsReport.js';

test('range items report preserves repeated products, per-line dispatch and partial returns',()=>{
 const paid={itemId:'cup',lineKey:'paid',itemName:'COPA <DORADA>',quantity:35};
 const courtesy={...paid,lineKey:'gift',itemName:'COPA CORTESÍA',quantity:5};
 const contract={id:'c',contractCode:'1225',customerName:'CLIENTE & UNO',eventDate:'2026-12-12',items:[paid,courtesy]};
 const rental={items:[paid,courtesy],operational:{inventoryStatus:'salio',dispatchReview:{items:[{lineKey:'paid',dispatchedQty:35},{lineKey:'gift',dispatchedQty:0}]}},returnReport:[{lineKey:'paid',returnedQty:30,missingQty:5}]};
 const before=structuredClone({contract,rental});
 const html=buildOrdersItemsReport({entries:[{contract,rental}],from:'2026-12-07',to:'2026-12-13'});
 assert.match(html,/07\/12\/2026 al 13\/12\/2026/);
 assert.match(html,/COPA &lt;DORADA&gt;/);assert.match(html,/CLIENTE &amp; UNO/);
 assert.match(html,/30\/35/);assert.equal((html.match(/class="center mark">✓/g)||[]).length,1);
 assert.equal((html.match(/<td class="center">[12]<\/td>/g)||[]).length,2);
 assert.deepEqual({contract,rental},before);
});

test('reports every filtered contract in chronological order, including no items and no movement',()=>{
 const entries=Array.from({length:85},(_,i)=>({contract:{id:String(i),contractCode:String(i),eventDate:i===0?'2026-12-13':'2026-12-07',items:[{itemId:'a',quantity:1}]}}));
 const html=buildOrdersItemsReport({entries,catalog:[{id:'a',name:'SILLA'}]});
 assert.equal((html.match(/class="contract-head"/g)||[]).length,85);
 assert.equal((html.match(/class="center mark">✓/g)||[]).length,0);
 assert.ok(html.indexOf('CONTRATO 1</b>')<html.indexOf('CONTRATO 0</b>'));
 assert.match(buildOrdersItemsReport({entries:[{contract:{id:'empty'}}]}),/Sin ítems registrados/);
});
