import test from 'node:test';import assert from 'node:assert/strict';import {resolvePettyExpenseCategory,matchesPettyExpenseCategory,matchesPettyMovementQuery} from './pettyExpenseCategories.js';import {getCashMovementRegistrant,getCashMovementBeneficiary} from './cashMovementParties.js';
test('same salary classification for raw labels, IDs and renamed categories; unknown values remain selectable',()=>{
 const custom=[{id:'sueldos',label:'REMUNERACIONES',className:'payroll',aliases:['Sueldos']}];
 for(const category of ['SUELDOS','sueldos','Sueldos','REMUNERACIONES']){const row={category,responsible:'FLOR FERRUFINO'};assert.equal(resolvePettyExpenseCategory(row,custom).id,'sueldos');assert.equal(matchesPettyExpenseCategory(row,'payroll',custom),true);assert.equal(matchesPettyMovementQuery(row,'flor remuneraciones ferru',custom),true);}
 assert.equal(resolvePettyExpenseCategory({category:'anticipo_sueldos'}).id,'anticipo_sueldos');assert.equal(resolvePettyExpenseCategory({category:'LEGACY ESPECIAL',description:'DETALLE'}).id,'LEGACY ESPECIAL');
 const row={createdBy:'FLOR FERRUFINO',createdByName:'LISBETH MUNOZ',responsible:'FLOR FERRUFINO'};assert.equal(getCashMovementRegistrant(row),'LISBETH MUNOZ');assert.equal(getCashMovementBeneficiary(row),'FLOR FERRUFINO');
});
