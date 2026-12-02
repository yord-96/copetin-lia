import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getProductUploadInfo } from './productImageStore.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cacheRoot = path.resolve(process.env.PRODUCT_THUMBNAIL_DIR || path.join(projectRoot, 'data/product-thumbnails'));
let sharpPromise;
const getSharp = () => sharpPromise ??= import('sharp').then(({ default: sharp }) => {
  sharp.concurrency(1);
  sharp.cache({ memory: 16, files: 0, items: 32 });
  return sharp;
});
let running = 0;
const waiting = [];
const inFlight = new Map();
const limited = async work => {
  if (running >= 2) {
    if (waiting.length >= 32) throw Object.assign(new Error('Miniaturas ocupadas. Intenta de nuevo.'), { statusCode: 503 });
    await new Promise(resolve => waiting.push(resolve));
  } else running++;
  try { return await work(); }
  finally { const next = waiting.shift(); if (next) next(); else running--; }
};

export async function getProductThumbnail(filename) {
  if (!/^[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/i.test(String(filename ?? ''))) {
    throw Object.assign(new Error('Imagen no válida.'), { statusCode: 400 });
  }
  const source = path.join(getProductUploadInfo().uploadDirectory, filename);
  const stat = await fs.stat(source).catch(() => null);
  if (!stat?.isFile()) throw Object.assign(new Error('Imagen no encontrada.'), { statusCode: 404 });
  const key = crypto.createHash('sha256').update(`${filename}:${stat.size}:${stat.mtimeMs}:256x192-v1`).digest('hex');
  const destination = path.join(cacheRoot, `${key}.jpg`);
  try { await fs.access(destination); return destination; } catch { /* Generate once. */ }
  if (!inFlight.has(key)) {
    const task = limited(async () => {
      const sharp = await getSharp();
      await fs.mkdir(cacheRoot, { recursive: true });
      const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
      try {
        await sharp(source, { limitInputPixels: 40_000_000 }).rotate()
          .resize(256, 192, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' })
          .jpeg({ quality: 65 }).toFile(temporary);
        await fs.rename(temporary, destination);
      } finally { await fs.unlink(temporary).catch(() => {}); }
      return destination;
    });
    inFlight.set(key, task);
    task.finally(() => inFlight.delete(key)).catch(() => {});
  }
  return inFlight.get(key);
}
