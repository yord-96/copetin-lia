import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import express from 'express';import {PDFDocument} from 'pdf-lib';
test('batch printing is manager-only, filters saved periods and leaves archives and state unchanged', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'copetin-slips-print-'));process.env.APP_STATE_FILE=path.join(root,'state.json');process.env.ATTENDANCE_SLIPS_DIR=path.join(root,'slips');process.env.APP_INTERNAL_KEY='slip-print-test';
 const {default:router}=await import('./documents.js');const {replaceStateSnapshot,getStateSnapshot}=await import('../storage/fileStateStore.js');const {saveAttendanceSlip,listAttendanceSlips}=await import('../storage/attendanceSlipStore.js');
 await replaceStateSnapshot({users:[{id:'m',fullName:'ARACELY SIERRA'},{id:'w',fullName:'Trabajador'}],settings:{}},null);
 const pdf=await PDFDocument.create();pdf.addPage([612,792]).drawText('Saved payment slip',{x:50,y:700});const buffer=Buffer.from(await pdf.save());
 for(let i=0;i<3;i++)await saveAttendanceSlip(buffer,{reference:'BP-'+i,personName:'PERSONA '+i,dateFrom:'2026-11-01',dateTo:'2026-11-30'},{fullName:'ARACELY SIERRA'});
 await saveAttendanceSlip(buffer,{reference:'OCT',personName:'Otro',dateFrom:'2026-10-01',dateTo:'2026-10-31'},{fullName:'ARACELY SIERRA'});
 const original=JSON.stringify((await getStateSnapshot()).state),archives=JSON.stringify(await listAttendanceSlips());const app=express();app.use(express.json());app.use(router);const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try {
 const call=(actorId='m',dateFrom='2026-11-01',dateTo='2026-11-30',key='slip-print-test')=>fetch(`http://127.0.0.1:${server.address().port}/__copetin_db/attendance/slips-print`,{method:'POST',headers:{'Content-Type':'application/json','X-App-Internal-Key':key},body:JSON.stringify({actorId,dateFrom,dateTo})});
 assert.equal((await call('w')).status,403);assert.equal((await call('m','2026-11-01','2026-11-30','wrong')).status,403);assert.equal((await call('m','bad')).status,400);assert.equal((await call('m','2026-12-01','2026-12-31')).status,404);
 const response=await call();assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/pdf/);const document=await PDFDocument.load(await response.arrayBuffer());assert.equal(document.getPageCount(),2);
 assert.equal(JSON.stringify((await getStateSnapshot()).state),original);assert.equal(JSON.stringify(await listAttendanceSlips()),archives);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
