import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContractBookTicket } from './contractBookTicket.js';
import { buildContractDocumentHtml } from '../services/webBridge.js';

test('reception ticket shows physical items, delivery marks and reception fields without prices', () => {
 const report={code:'1225',customer:'<Cliente>',eventDate:'12/12/2026',address:'SALÓN',guaranteeBs:20,guaranteeReceived:true,totalBs:90,servicePaidBs:50,servicePendingBs:40,rows:[{name:'Mesa <grande>',quantity:2,unitPriceBs:50,totalBs:100,delivered:true,comboKey:'combo',issues:[{text:'Falta 1',chargeBs:15}]},{name:'Silla',quantity:8,delivered:false,returned:true,comboKey:'combo',issues:[]},{name:'Servicio de transporte',isService:true,quantity:1,issues:[]}]};
 const before=JSON.stringify(report);const html=buildContractBookTicket(report);
 assert.match(html,/&lt;Cliente&gt;/);assert.match(html,/Mesa &lt;grande&gt;/);assert.ok(html.includes('<td class="qty">2</td><td class="mark"></td>'));assert.ok(html.includes('<td class="qty">8</td><td class="mark">DEV</td>'));
 assert.match(html,/Contrato Bs 90,00/);assert.match(html,/Pagado Bs 50,00/);assert.match(html,/Garantía Bs 20,00/);assert.match(html,/border:1px solid black/);assert.match(html,/RECIBIDO POR/);assert.doesNotMatch(html,/Firma:|Hora:|Fecha:|E = entregado|Casilla vacía|nombre completo|Control de recepción/);assert.ok(html.includes('<th class="mark">DEV</th>'));assert.match(html,/Falta 1/);assert.doesNotMatch(html,/Servicio de transporte|TOTAL GENERAL|precio unitario/);assert.equal(JSON.stringify(report),before);
 assert.match(buildContractBookTicket({...report,servicePaidBs:90,servicePendingBs:0,guaranteeBs:0}),/Pagado Bs 90,00/);
 assert.match(buildContractBookTicket({...report,servicePaidBs:0}),/Pagado Bs 0,00/);
 assert.match(buildContractBookTicket({...report,guaranteeBs:0}),/Sin garantía/);
});

test('reception data reuses the contract delivery E and existing paid/guarantee calculations',()=>{
 const item={itemId:'chair',lineKey:'chair-line',itemName:'SILLA',quantity:5,unitPriceBs:2,lineTotalBs:10};
 const contract={contractCode:'1225',items:[item],eventDate:'2026-12-12',payment:{paidAtApprovalBs:10,guaranteeStatus:'validado'},guarantee:{status:'validado',amountBs:20},totals:{itemsSubtotalBs:10,totalBs:10,guaranteeBs:20}};
 const rental={orderCode:'OS-00468',items:[item],operational:{inventoryStatus:'salio'}};
 const report=buildContractDocumentHtml({contract,rental,items:[],cashMovements:[],deliveries:[],settings:{},documentKind:'book',bookOutput:'data'});
 assert.equal(report.rows[0].delivered,true);assert.equal(report.servicePendingBs,0);assert.equal(report.guaranteeReceived,true);assert.equal(report.orderCode,'OS-00468');
 const html=buildContractBookTicket(report);assert.match(html,/Pagado Bs 10,00/);assert.match(html,/Garantía Bs 20,00/);assert.ok(!html.includes('<th class="mark">E</th>'));assert.match(html,/font-size:10pt;font-weight:bold/);
});
