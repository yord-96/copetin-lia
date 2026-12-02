import { PDFDocument, rgb } from 'pdf-lib';

// Saved slips occupy the top half of a letter page. Keep vector text and the
// original signed/payment data rather than rebuilding the slip from live state.
export async function buildAttendanceSlipsPrint(rows, readSlip) {
  if (!rows.length) throw Object.assign(new Error('No hay boletas guardadas para este período.'), { statusCode: 404 });
  const output = await PDFDocument.create();
  output.setTitle('Boletas de pago - dos por hoja carta');
  let target;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const saved = await readSlip(row.id);
    const source = await PDFDocument.load(Buffer.from(saved.pdf, 'base64'));
    if (source.getPageCount() !== 1) throw Object.assign(new Error(`La boleta ${row.reference} no tiene el formato de media hoja. Imprímela individualmente.`), { statusCode: 422 });
    const page = source.getPage(0);
    const { width, height } = page.getSize();
    if (page.getRotation().angle !== 0 || Math.abs(width / height - 612 / 792) > 0.01) throw Object.assign(new Error(`La boleta ${row.reference} no tiene formato carta. Imprímela individualmente.`), { statusCode: 422 });
    const margin = 10 * 72 / 25.4;
    const embedded = await output.embedPage(page, { left: margin, bottom: height / 2, right: width - margin, top: height - margin });
    if (index % 2 === 0) {
      target = output.addPage([612, 792]);
      if (index + 1 < rows.length) target.drawLine({ start: { x: 28, y: 396 }, end: { x: 584, y: 396 }, thickness: 0.4, dashArray: [3, 3], color: rgb(0.8, 0.8, 0.8) });
    }
    const scale = Math.min((612 - 2 * margin) / embedded.width, (396 - margin - 4) / embedded.height);
    const drawWidth = embedded.width * scale, drawHeight = embedded.height * scale;
    target.drawPage(embedded, { x: (612 - drawWidth) / 2, y: index % 2 === 0 ? 792 - margin - drawHeight : margin, width: drawWidth, height: drawHeight });
  }
  return Buffer.from(await output.save());
}
