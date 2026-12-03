import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { PDFDocument } from 'pdf-lib';

test('basic report is restricted to the three attendance managers and reads the full range', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'copetin-basic-report-'));
  process.env.APP_STATE_FILE = path.join(root, 'state.json'); process.env.APP_INTERNAL_KEY = 'basic-report-test';
  process.env.DOCUMENT_PDF_CACHE_DIR = path.join(root, 'pdf'); process.env.CHROMIUM_USER_DATA_DIR = path.join(root, 'chrome');
  const { default: router } = await import('./documents.js');
  const { replaceStateSnapshot, getAttendanceStateSnapshot } = await import('../storage/fileStateStore.js');
  const { closeDocumentPdfRenderer } = await import('../storage/documentPdfRenderer.js');
  await replaceStateSnapshot({ users: [
    { id: 'y', fullName: 'YORDY COPA CEREZO' }, { id: 'l', fullName: 'LISBETH MUÑOZ' }, { id: 'a', fullName: 'ARACELY SIERRA' },
    { id: 'w', fullName: 'LUIS VEGA', roleIds: ['developer'] }, { id: 'off', fullName: 'ARACELY SIERRA', status: 'inactive' },
  ], attendanceRecords: [{ id: '1', userId: 'w', userName: 'LUIS VEGA', type: 'entrada', capturedAt: '2026-12-03T12:01:59Z' }], settings: {} }, null);
  const original = JSON.stringify((await getAttendanceStateSnapshot()).state);
  const app = express(); app.use(express.json()); app.use(router);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const call = (actorId, overrides = {}, key = 'basic-report-test') => fetch(`http://127.0.0.1:${server.address().port}/__copetin_db/attendance/basic-report`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-App-Internal-Key': key }, body: JSON.stringify({ actorId, dateFrom: '2026-12-03', dateTo: '2026-12-03', ...overrides }) });
  try {
    for (const actor of ['w', 'off', 'missing']) assert.equal((await call(actor)).status, 403);
    assert.equal((await call('y', {}, 'wrong')).status, 403);
    assert.equal((await call('y', { dateFrom: 'bad' })).status, 400);
    for (const actor of ['y', 'l', 'a']) {
      const response = await call(actor); assert.equal(response.status, 200, await response.clone().text());
      assert.match(response.headers.get('content-type'), /application\/pdf/);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const pdf = await PDFDocument.load(await response.arrayBuffer()); assert.equal(pdf.getPageCount(), 1);
      assert.deepEqual(pdf.getPage(0).getSize(), { width: 612, height: 792 });
    }
    assert.equal(JSON.stringify((await getAttendanceStateSnapshot()).state), original);
  } finally { await new Promise(resolve => server.close(resolve)); await closeDocumentPdfRenderer(); }
});
