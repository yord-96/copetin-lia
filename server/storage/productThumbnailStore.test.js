import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'copetin-thumbnail-test-'));
process.env.PRODUCT_UPLOAD_DIR = root;
process.env.PRODUCT_THUMBNAIL_DIR = path.join(root, 'cache');
const { getProductThumbnail } = await import('./productThumbnailStore.js');

test('large original produces one cached compact thumbnail and refreshes when source changes', async () => {
  const file = path.join(root, 'product-test.png');
  await sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#dc2376' } }).png().toFile(file);
  const paths = await Promise.all(Array.from({ length: 12 }, () => getProductThumbnail('product-test.png')));
  assert.equal(new Set(paths).size, 1);
  const meta = await sharp(paths[0]).metadata(); assert.equal(meta.width, 256); assert.equal(meta.height, 192); assert.equal(meta.format, 'jpeg');
  assert.ok((await fs.stat(paths[0])).size < 20000);
  assert.equal(await getProductThumbnail('product-test.png'), paths[0]);
  await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#184294' } }).png().toFile(file);
  assert.notEqual(await getProductThumbnail('product-test.png'), paths[0]);
});

test('thumbnail lookup refuses traversal and missing images', async () => {
  await assert.rejects(getProductThumbnail('../product-test.png'), { statusCode: 400 });
  await assert.rejects(getProductThumbnail('absent.png'), { statusCode: 404 });
});

test('public thumbnail endpoint serves a small cacheable JPEG', async () => {
  const { default: express } = await import('express');
  const { default: router } = await import('../routes/uploads.js');
  const app = express(); app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/uploads/product-thumbnails/product-test.png`);
    assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /image\/jpeg/);
    assert.match(response.headers.get('cache-control'), /max-age=2592000/);
    assert.ok((await response.arrayBuffer()).byteLength < 20000);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
