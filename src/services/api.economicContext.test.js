import test from 'node:test';import assert from 'node:assert/strict';
test('post-save economic refresh is read-only and ordinary opening still checks legacy repair',async()=>{
 const originalWindow=globalThis.window,originalFetch=globalThis.fetch;const storage=new Map();globalThis.window={location:{hostname:'tucopetin.test',protocol:'https:'},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}};const calls=[];
 globalThis.fetch=async(url,options)=>{calls.push({url,method:options.method});return new Response(JSON.stringify(url.endsWith('repair-legacy-reset')?{repaired:false}:{contract:{id:'c'},cashMovements:[]}),{status:200});};
 try{const{api}=await import('./api.js');await api.contracts.getEconomicContext('c',{repairLegacy:false});assert.equal(calls.length,1);assert.equal(calls[0].method,'GET');calls.length=0;await api.contracts.getEconomicContext('c');assert.equal(calls.length,2);assert.equal(calls[0].method,'POST');assert.equal(calls[1].method,'GET');}finally{globalThis.window=originalWindow;globalThis.fetch=originalFetch;}
});
