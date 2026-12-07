import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { PDFDocument } from 'pdf-lib';

test('protected thermal endpoint produces a single 80 mm ticket with adaptive length and keeps state unchanged', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'contract-ticket-'));
  process.env.APP_STATE_FILE = path.join(root, 'state.json');
  process.env.APP_INTERNAL_KEY = 'ticket-test';
  process.env.DOCUMENT_PDF_CACHE_DIR = path.join(root, 'pdf');
  process.env.CHROMIUM_USER_DATA_DIR = path.join(root, 'chrome');
  process.env.CHROMIUM_EXECUTABLE_PATH = process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome-stable';
  const { default: router } = await import('./documents.js');
  const { replaceStateSnapshot, getStateSnapshot } = await import('../storage/fileStateStore.js');
  const { closeDocumentPdfRenderer } = await import('../storage/documentPdfRenderer.js');
  const makeContract = (id, count) => ({ id, contractCode: id, customerName: 'Cliente', eventDate: '2026-12-12', items: Array.from({ length: count }, (_, i) => ({ itemId: 'item' + i, itemName: 'Producto de nombre largo para comprobar ajuste sin cortes ' + i, quantity: 2, unitPriceBs: 5, lineTotalBs: 10 })), totals: { totalBs: count * 10, itemsSubtotalBs: count * 10 } });
  await replaceStateSnapshot({ contracts: [makeContract('short', 2), makeContract('long', 60)], items: [], rentals: [], cashMovements: [], settings: {} }, null);
  const before = JSON.stringify((await getStateSnapshot()).state);
  const app = express(); app.use(router);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = id => `http://127.0.0.1:${server.address().port}/__copetin_db/contracts/${id}/pdf?layout=thermal`;
    assert.equal((await fetch(url('short'))).status, 401);
    const heights = [];
    for (const id of ['short', 'long']) {
      const response = await fetch(url(id), { headers: { 'X-App-Internal-Key': 'ticket-test' } });
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(response.headers.get('x-contract-paper-size'), '80mm');
      const pdf = await PDFDocument.load(await response.arrayBuffer());
      assert.equal(pdf.getPageCount(), 1);
      const size = pdf.getPage(0).getSize();
      assert.ok(Math.abs(size.width * 25.4 / 72 - 80) < .5);
      heights.push(size.height);
    }
    assert.ok(heights[1] > heights[0] * 3);
    assert.equal(JSON.stringify((await getStateSnapshot()).state), before);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await closeDocumentPdfRenderer();
    await fs.rm(root, { recursive: true, force: true });
  }
});
