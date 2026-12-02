import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { generateMiniCatalogPdf, prepareMiniCatalogRows } from './miniInventoryCatalog.js';

test('all products survive pagination and missing photos; photo work stays bounded', async () => {
  const rows = Array.from({ length: 83 }, (_, id) => ({ id, name: `SILLA NIÑO ${id}`, category: 'SILLAS', imageUrl: `/photo/${id}`, inventoryArea: 'mobiliario' }));
  let running = 0, max = 0, last;
  const result = await generateMiniCatalogPdf({ rows, onProgress: progress => { last = progress; }, thumbnail: async () => {
    max = Math.max(max, ++running); await new Promise(resolve => setTimeout(resolve, 1)); running--; return null;
  } });
  const document = await PDFDocument.load(await result.blob.arrayBuffer());
  assert.equal(document.getPageCount(), 5);
  assert.equal(result.count, 83); assert.equal(result.missingImages, 83);
  assert.equal(last.done, 83); assert.equal(last.phase, 'saving'); assert.equal(max, 2);
});

test('cancelling stops the remaining image work and never produces a partial catalog', async () => {
  const controller = new AbortController(); let calls = 0;
  await assert.rejects(generateMiniCatalogPdf({ rows: Array.from({length: 1000}, (_, id) => ({id, name: 'Producto'})), signal: controller.signal,
    thumbnail: async () => { calls++; controller.abort(); return null; },
  }), { name: 'AbortError' });
  assert.ok(calls <= 2);
});

test('deleted products are excluded and rows sort by area, category and name without losing image fields', () => {
  const rows = [{id:'b',name:'Z',category:'SILLAS',imageUrl:'/z',inventoryArea:'mobiliario'}, {id:'a',name:'A',category:'SILLAS',inventoryArea:'mobiliario'}, {id:'d',deletedAt:'today'}];
  assert.deepEqual(prepareMiniCatalogRows(rows).map(row => row.id), ['a','b']);
  assert.equal(prepareMiniCatalogRows(rows)[1].imageUrl, '/z');
});
