import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import express from 'express';import {PDFDocument} from 'pdf-lib';
test('batch printing generates missing slips once, reuses archived slips and is manager-only', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'copetin-slips-generate-'));process.env.APP_STATE_FILE=path.join(root,'state.json');process.env.ATTENDANCE_SLIPS_DIR=path.join(root,'slips');process.env.APP_INTERNAL_KEY='slip-print-test';process.env.DOCUMENT_PDF_CACHE_DIR=path.join(root,'pdf');process.env.CHROMIUM_USER_DATA_DIR=path.join(root,'chrome');
 const {default:router}=await import('./documents.js');const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');const {saveAttendanceSlip,listAttendanceSlips}=await import('../storage/attendanceSlipStore.js');const {closeDocumentPdfRenderer}=await import('../storage/documentPdfRenderer.js');
 await replaceStateSnapshot({users:[{id:'m',fullName:'ARACELY SIERRA'},{id:'l',fullName:'LUIS VEGA'},{id:'k',fullName:'KARINA CARRASCO'},{id:'a',fullName:'ANA PEREZ'}],settings:{}},null);
 const pdf=await PDFDocument.create();pdf.addPage([612,792]).drawText('Saved payment slip',{x:50,y:700});const buffer=Buffer.from(await pdf.save());
 for(const [index,name] of ['LUIS VEGA','LUIS VEGA','KARINA CARRASCO'].entries()) await saveAttendanceSlip(buffer,{reference:'BP-'+index,personName:name,dateFrom:'2026-11-01',dateTo:'2026-11-30'},{fullName:'ARACELY SIERRA'});
 await saveAttendanceSlip(buffer,{reference:'OCT',personName:'ANA PEREZ',dateFrom:'2026-10-01',dateTo:'2026-10-31'},{fullName:'ARACELY SIERRA'});
 const original=JSON.stringify((await getStateSnapshot()).state),archives=await listAttendanceSlips();const app=express();app.use(express.json());app.use(router);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try {
 const call=(actorId='m',dateFrom='2026-11-01',key='slip-print-test')=>fetch(`http://127.0.0.1:${server.address().port}/__copetin_db/attendance/slips-print`,{method:'POST',headers:{'Content-Type':'application/json','X-App-Internal-Key':key},body:JSON.stringify({actorId,dateFrom,dateTo:'2026-11-30'})});
 assert.equal((await call('l')).status,403);assert.equal((await call('m','2026-11-01','wrong')).status,403);assert.equal((await call('m','bad')).status,400);
 const responses=await Promise.all([call(),call()]);for(const response of responses){assert.equal(response.status,200,await response.clone().text());assert.match(response.headers.get('content-type'),/application\/pdf/);const document=await PDFDocument.load(await response.arrayBuffer());assert.equal(document.getPageCount(),2);}
 const updated=await listAttendanceSlips();assert.equal(updated.length,6);for(const row of archives)assert.deepEqual(updated.find(r=>r.id===row.id),row);
 assert.deepEqual(updated.filter(r=>!archives.some(old=>old.id===r.id)).map(r=>r.personKey).sort(),['id:a','id:m']);
 const repeated=await call();assert.equal(repeated.status,200);assert.equal((await listAttendanceSlips()).length,6);
 assert.equal(JSON.stringify((await getStateSnapshot()).state),original);
 }finally{await new Promise(resolve=>server.close(resolve));await closeDocumentPdfRenderer();}
});
