import test from 'node:test';
import assert from 'node:assert/strict';
import {buildItemSearchPrint} from './ordersItemSearchPrint.js';
import {ordersItemSearchRows,filterOrdersItemSearchRows} from './ordersItemSearch.js';

test('imprime todos los resultados filtrados, incluso fuera de la primera página',()=>{
 const entries=Array.from({length:52},(_,i)=>({contract:{id:String(i),customerName:'<CLIENTE>',items:[{itemName:i===51?'SILLA':'CAMINITO NAVIDEÑO '+i,quantity:2,unitPriceBs:15}]}}));
 const query='camin nav';
 const rows=filterOrdersItemSearchRows(ordersItemSearchRows(entries),query);
 const html=buildItemSearchPrint({rows,query,movementLabel:'Todos',from:'2026-12-07',to:'2026-12-27'});
 assert.match(html,/51 líneas · 51 contratos · 102 unidades/);
 assert.match(html,/CAMINITO NAVIDEÑO 50/);
 assert.match(html,/&lt;CLIENTE&gt;/);
 assert.doesNotMatch(html,/SILLA|<CLIENTE>/);
 assert.match(html,/07\/12\/2026 al 27\/12\/2026/);
});
