import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAvailabilityPeriod, getProjectedInventoryAvailability} from './availability.js';
import {buildItemCommitmentsReport} from './itemCommitmentsReport.js';
import {buildAvailabilityReport} from './availabilityReport.js';

const period = buildAvailabilityPeriod({deliveryDate:'2026-12-23', pickupDate:'2026-12-27'});
const item = {id:'t', name:'Toldo 8x20', controlsStock:false, totalStock:0};
const line = {itemId:'t', quantity:3, controlsStock:false, internalReservedQty:0};
const rental = {id:'r', contractId:'c', contractCode:'4320', eventDate:'2026-12-24', dueDate:'2026-12-25', status:'active',
  items:[{...line,lineKey:'a'},{...line,lineKey:'b'}],
  partialReturnReport:{items:[{lineKey:'a',returnedQty:1,returnedToAvailableQty:0}]}};
test('sin control: agrupa líneas por contrato y separa tentativas sin reservar inventario',()=>{
  const contract={id:'c',contractCode:'4320',eventDate:rental.eventDate,status:'aprobado',items:[line]};
  const args={period,items:[item],rentals:[rental,{...rental,id:'old',status:'returned'},{...rental,id:'void',status:'cancelled'}],
    contracts:[contract,{...contract,id:'d',contractCode:'4321',eventDate:'2026-12-26'},
      {...contract,id:'out',eventDate:'2027-01-02'},{...contract,id:'draft',status:'pendiente'}]};
  const row=getProjectedInventoryAvailability({...args,includeUncontrolled:true}).get('t');
  assert.equal(row.hardReservedQty,8);
  assert.deepEqual(row.hardReservedQtyRecords.map(r=>[r.contractCode,r.quantity]),[['4320',5],['4321',3]]);
  assert.equal(row.softReservedQty,3);
  assert.equal(getProjectedInventoryAvailability(args).get('t').hardReservedQty,0);
  const html=buildAvailabilityReport({entries:[{row:{...row,item},commitments:row.hardReservedQtyRecords}]});
  assert.match(html,/4321/);
  assert.match(html,/Disponible <b>—/);
  const detail=buildItemCommitmentsReport({itemName:item.name,stockControlled:false,reserved:8,records:row.hardReservedQtyRecords});
  assert.match(detail,/Alquilado en el período: 8/);
  assert.doesNotMatch(detail,/Disponible:/);
});
test('la cantidad operativa del resumen prevalece sobre la reserva interna en cero',()=>{
  const summary=getProjectedInventoryAvailability({period,includeUncontrolled:true,items:[item],
    rentals:[{...rental,partialReturnReport:null,items:[{...line,outstandingContractQty:2}]}]});
  assert.equal(summary.get('t').hardReservedQty,2);
});
