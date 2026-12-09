import test from 'node:test';import assert from 'node:assert/strict';import {contractVipClient} from './contractVipClient.js';
test('resolves direct and merged VIP account from stored IDs only',()=>{
 const clients=[{id:'vip',name:'DANIELA AYALA',prepaidEnabled:true,mergedClientIds:['old']}];
 assert.equal(contractVipClient(clients,{clientId:'vip'}).id,'vip');assert.equal(contractVipClient(clients,{clientId:'old'}).id,'vip');
 assert.equal(contractVipClient(clients,{customerName:'DANIELA AYALA'}),null);assert.equal(contractVipClient(clients,{clientId:'other'}),null);
 for(const patch of [{deletedAt:'today'},{prepaidEnabled:false},{mergedIntoClientId:'another'}])assert.equal(contractVipClient([{...clients[0],...patch}],{clientId:'vip'}),null);
});
