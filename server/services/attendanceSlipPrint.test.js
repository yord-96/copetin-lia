import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { buildAttendanceSlipsPrint } from './attendanceSlipPrint.js';
import { selectSlipsForPrint, validateSlipPrintPeriod } from '../../src/utils/attendanceSlipBatch.js';

test('period selection includes every saved slip, keeps duplicates and sorts by person', () => {
  const rows = [{id:'old',personName:'Otro',dateFrom:'2026-10-01',dateTo:'2026-10-31'}, {id:'l1',personName:'LUIS',dateFrom:'2026-11-01',dateTo:'2026-11-30'}, {id:'k',personName:'KARINA',dateFrom:'2026-11-01',dateTo:'2026-11-15'}, {id:'l2',personName:'LUIS',dateFrom:'2026-11-01',dateTo:'2026-11-30'}];
  assert.deepEqual(selectSlipsForPrint(rows, {dateFrom:'2026-11-01',dateTo:'2026-11-30'}).map(r=>r.id), ['k','l1','l2']);
  for (const dateFrom of ['bad','2026-02-30','2026-12-31']) assert.throws(()=>validateSlipPrintPeriod({dateFrom,dateTo:'2026-11-30'}));
});

test('three archived slips produce two letter pages without rebuilding payments', async () => {
  const rows = ['A','B','C'].map(id=>({id,reference:id})); let reads=0;
  const result = await buildAttendanceSlipsPrint(rows, async id => {
    reads++;
    const pdf=await PDFDocument.create();const page=pdf.addPage([612,792]);const font=await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText(`SAVED SLIP ${id} - PAID 123.45`,{x:48,y:730,font,size:12});
    page.drawText('EMPLOYEE SIGNATURE',{x:48,y:415,font,size:12});
    return {pdf:Buffer.from(await pdf.save()).toString('base64')};
  });
  const document=await PDFDocument.load(result); assert.equal(reads,3);assert.equal(document.getPageCount(),2);
  for (const page of document.getPages()) assert.deepEqual(page.getSize(),{width:612,height:792});
});

test('empty periods and incompatible files fail instead of silently omitting slips', async () => {
  await assert.rejects(buildAttendanceSlipsPrint([],()=>{}),{statusCode:404});
  const pdf=await PDFDocument.create();pdf.addPage();pdf.addPage();
  await assert.rejects(buildAttendanceSlipsPrint([{id:'a',reference:'BP-A'}],async()=>({pdf:Buffer.from(await pdf.save()).toString('base64')})),{statusCode:422});
});
