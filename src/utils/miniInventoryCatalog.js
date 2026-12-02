import { getProductImageSrc } from './productImage.js';
import { getInventoryAreaLabel, resolveInventoryArea } from './inventoryArea.js';

export const CATALOG_PAGE_SIZE = 20;
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const checkAbort = signal => { if (signal?.aborted) throw new DOMException('Generación cancelada.', 'AbortError'); };
const printable = value => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e\xa0-\xff]/g, '').replace(/\s+/g, ' ').trim();

export function prepareMiniCatalogRows(rows) {
  return rows.filter(row => row && !row.deletedAt).map(row => ({ ...row, catalogArea: getInventoryAreaLabel(resolveInventoryArea(row)) }))
    .sort((a, b) => a.catalogArea.localeCompare(b.catalogArea, 'es') || String(a.category ?? '').localeCompare(String(b.category ?? ''), 'es') || String(a.name ?? '').localeCompare(String(b.name ?? ''), 'es'));
}

// Only two original photos are decoded at a time. The PDF retains small JPEGs,
// never full-size photos, duplicate backgrounds, or thousands of DOM nodes.
export async function createCatalogThumbnail(src, { signal } = {}) {
  // Local product originals can be several MB: download the server thumbnail instead.
  const serverThumbnail = src?.startsWith('/uploads/products/');
  if (serverThumbnail) src = src.replace('/uploads/products/', '/uploads/product-thumbnails/');
  if (!src) return null;
  checkAbort(signal);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 8000);
  let bitmap;
  try {
    const response = await fetch(src, { signal: controller.signal, credentials: 'same-origin' });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob.size || blob.size > 20 * 1024 * 1024) return null;
    if (serverThumbnail && blob.type === 'image/jpeg' && blob.size < 256 * 1024) return new Uint8Array(await blob.arrayBuffer());
    bitmap = await createImageBitmap(blob);
    checkAbort(signal);
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 192;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, 256, 192);
    const scale = Math.min(256 / bitmap.width, 192 / bitmap.height);
    context.drawImage(bitmap, (256 - bitmap.width * scale) / 2, (192 - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale);
    return new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.65))).arrayBuffer());
  } catch (error) {
    checkAbort(signal);
    if (error?.name === 'AbortError' || error instanceof TypeError || error?.name === 'InvalidStateError' || error?.name === 'EncodingError') return null;
    return null;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); bitmap?.close(); }
}

const fitLines = (text, font, size, width, maxLines) => {
  const lines = []; let rest = printable(text);
  while (rest && lines.length < maxLines) {
    let end = rest.length;
    while (end > 0 && font.widthOfTextAtSize(rest.slice(0, end), size) > width) end--;
    if (!end) break;
    if (end < rest.length && lines.length < maxLines - 1) {
      const space = rest.lastIndexOf(' ', end); if (space > end / 2) end = space;
    }
    let line = rest.slice(0, end).trim(); rest = rest.slice(end).trim();
    if (rest && lines.length === maxLines - 1) {
      while (line && font.widthOfTextAtSize(`${line}...`, size) > width) line = line.slice(0, -1);
      line += '...';
    }
    lines.push(line);
  }
  return lines;
};

export async function generateMiniCatalogPdf({ rows, signal, onProgress = () => {}, thumbnail = createCatalogThumbnail }) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  checkAbort(signal);
  const products = prepareMiniCatalogRows(rows);
  if (!products.length) throw new Error('No hay productos para generar el catálogo.');
  const pdf = await PDFDocument.create();
  pdf.setTitle('El Copetín - Mini catálogo de productos'); pdf.setAuthor('El Copetín');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.16, 0.23), muted = rgb(0.4, 0.43, 0.46), orange = rgb(0.82, 0.29, 0.06);
  let done = 0, missingImages = 0;
  const pageCount = Math.ceil(products.length / CATALOG_PAGE_SIZE);
  const date = new Date().toLocaleDateString('es-BO');
  for (let offset = 0; offset < products.length; offset += CATALOG_PAGE_SIZE) {
    checkAbort(signal);
    const batch = products.slice(offset, offset + CATALOG_PAGE_SIZE);
    const images = new Array(batch.length); let next = 0;
    await Promise.all(Array.from({ length: 2 }, async () => {
      while (next < batch.length) {
        const index = next++; checkAbort(signal);
        images[index] = await thumbnail(getProductImageSrc(batch[index]), { signal });
        if (!images[index]) missingImages++;
        onProgress({ done: ++done, total: products.length, missingImages, phase: 'images' });
        await pause();
      }
    }));
    const page = pdf.addPage([595.28, 841.89]);
    const text = (value, x, y, size = 8, font = regular, color = ink) => page.drawText(printable(value), { x, y, size, font, color });
    text('EL COPETÍN', 24, 814, 16, bold, orange);
    text('MINI CATÁLOGO DE PRODUCTOS', 24, 799, 9, bold);
    text(`${products.length} productos · ${date}`, 375, 807, 8, regular, muted);
    page.drawLine({ start: { x: 24, y: 788 }, end: { x: 571, y: 788 }, thickness: 1, color: orange });
    for (let index = 0; index < batch.length; index++) {
      checkAbort(signal);
      const row = batch[index], x = 24 + (index % 4) * 139, top = 779 - Math.floor(index / 4) * 144;
      page.drawRectangle({ x, y: top - 137, width: 130, height: 137, borderWidth: 0.5, borderColor: rgb(0.86, 0.87, 0.88) });
      if (images[index]) {
        const image = await pdf.embedJpg(images[index]);
        const size = image.scaleToFit(116, 77);
        page.drawImage(image, { x: x + (130 - size.width) / 2, y: top - 82, ...size });
      } else text('Imagen pendiente', x + 27, top - 44, 7, regular, muted);
      text(row.catalogArea, x + 6, top - 89, 6, bold, orange);
      fitLines(row.name || 'Producto sin nombre', bold, 7.5, 118, 2).forEach((line, i) => text(line, x + 6, top - 99 - i * 9, 7.5, bold));
      fitLines([row.category, row.itemColor, row.brand].filter(Boolean).join(' · '), regular, 6, 118, 1).forEach(line => text(line, x + 6, top - 119, 6, regular, muted));
      text(`Ref. ${printable(row.sku || row.id).slice(0, 24)}`, x + 6, top - 130, 6, regular, muted);
    }
    text('Disponibilidad y condiciones a confirmar al reservar.', 24, 25, 7, regular, muted);
    text(`${Math.floor(offset / CATALOG_PAGE_SIZE) + 1} / ${pageCount}`, 540, 25, 7, regular, muted);
    await pause();
  }
  checkAbort(signal);
  onProgress({ done, total: products.length, missingImages, phase: 'saving' });
  await pause();
  const bytes = await pdf.save({ objectsPerTick: 25 });
  checkAbort(signal);
  return { blob: new Blob([bytes], { type: 'application/pdf' }), count: products.length, pages: pageCount, missingImages };
}
