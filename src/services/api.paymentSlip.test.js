import test from 'node:test';
import assert from 'node:assert/strict';
test('payment slip rendering sends archive metadata while generic PDF reports keep their independent payload',async()=>{
 const originalWindow=globalThis.window,originalFetch=globalThis.fetch;
 globalThis.window={location:{hostname:'tucopetin.test',protocol:'https:',origin:'https://tucopetin.test'},localStorage:{getItem:()=>null}};
 const {api}=await import('./api.js');const requests=[];
 globalThis.fetch=async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});return new Response('%PDF-test',{headers:{'Content-Type':'application/pdf'}})};
 try {
 const slip={reference:'BP-test',personName:'QA'};
 await api.attendance.generatePaymentSlip({html:'<p>Boleta</p>',fileName:'test.pdf',actorId:'manager',slip});
 assert.equal(requests[0].body.actorId,'manager');assert.deepEqual(requests[0].body.slip,slip);
 await api.reports.renderPdf({html:'<p>Reporte</p>',fileName:'report.pdf'});
 assert.equal(requests[1].body.actorId,undefined);assert.equal(requests[1].body.slip,undefined);assert.equal(requests.length,2);
 }finally{globalThis.window=originalWindow;globalThis.fetch=originalFetch;}
});
