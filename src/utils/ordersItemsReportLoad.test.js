import test from 'node:test';
import assert from 'node:assert/strict';
import {loadOrdersItemsReportEntries} from './ordersItemsReportLoad.js';
import {buildOrdersItemsReport} from './ordersItemsReport.js';
test('loads summary rows before printing and bounds concurrent detail requests',async()=>{
 const summaries=Array.from({length:85},(_,id)=>({id,contractCode:String(id),_summaryOnly:true}));
 let active=0,max=0;
 const entries=await loadOrdersItemsReportEntries(summaries,async row=>{
   max=Math.max(max,++active);await new Promise(resolve=>setTimeout(resolve,1));active--;
   const items=[{itemId:'chair',itemName:'SILLA',quantity:10}];
   return {contract:{...row,_summaryOnly:false,items},rental:{items,operational:{inventoryStatus:'salio'}}};
 });
 assert.equal(entries.length,85);assert.equal(max,2);assert.equal(entries[84].contract.id,84);
 const html=buildOrdersItemsReport({entries});assert.equal((html.match(/>SILLA</g)||[]).length,85);assert.doesNotMatch(html,/Sin ítems registrados/);
});
test('a failed or incomplete detail request fails the report instead of printing missing items',async()=>{
 await assert.rejects(loadOrdersItemsReportEntries([{id:'a'}],async()=>({contract:{_summaryOnly:true}})),/ítems completos/);
 await assert.rejects(loadOrdersItemsReportEntries([{id:'a'}],async()=>{throw Error('Sin conexión');}),/Sin conexión/);
});
