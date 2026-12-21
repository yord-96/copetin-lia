import { PDFDocument } from 'pdf-lib';
﻿import crypto from 'node:crypto';
import { buildWorkedHoursRegister } from '../../src/utils/workedHoursRegister.js';
import { buildAttendancePaymentSlip } from '../../src/utils/attendancePaymentSlip.js';
import { getAttendancePaymentCash } from '../../src/utils/attendancePaymentCash.js';
import { getAttendanceDateKey } from '../../src/utils/attendanceAnalysis.js';

const nameKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export async function prepareAllAttendanceSlips({ state, period, maxIntervalHours = 18, actor, archive, render, renderBatch, now = new Date() }) {
  // Use exactly the same complete roster and hour calculations as the hours register.
  const report = buildWorkedHoursRegister(state, { ...period, maxIntervalHours, now });
  if (!report.rows.length) throw Object.assign(new Error('No hay trabajadores para este período.'), { statusCode: 404 });
  const saved = (await archive.list()).filter(row => row.dateFrom === period.dateFrom && row.dateTo === period.dateTo)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
  const nameCounts = new Map();
  for (const person of report.rows) nameCounts.set(nameKey(person.name), (nameCounts.get(nameKey(person.name)) || 0) + 1);
  const users = new Map((state.users ?? []).map(user => ['id:' + user.id, user]));
  const rows = [], pending = []; let generated = 0;
  for (const person of report.rows) {
    const existing = saved.find(row => row.personKey ? row.personKey === person.id : nameCounts.get(nameKey(person.name)) === 1 && nameKey(row.personName) === nameKey(person.name));
    if (existing) { rows.push(existing); continue; }
    const user = users.get(person.id);
    const cash = user ? getAttendancePaymentCash(state, { personKey: person.id, ...period }) : null;
    const date = getAttendanceDateKey(now);
    const reference = `BP-${date.replaceAll('-', '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const draft = { mode: 'fixed', salary: '', extraHours: '', extraRate: '', bonus: '', advances: cash?.advances || '', discounts: cash?.discounts || '', paid: '',
      position: user?.position || user?.jobTitle || '', representative: 'Marisol Sequeiros', date, notes: '' };
    const slipNumber = await archive.reserveSlipNumber?.() ?? saved.length + pending.length + 1;
    const html = buildAttendancePaymentSlip({ slipNumber, person: { ...person, workedDays: person.days ?? '', minutes: person.minutes }, draft, filters: period, reference, allowBlankPosition: true });
    const metadata = { slipNumber, reference, personKey: person.id, personName: person.name, ...period, date };
    pending.push({ html, fileName: reference + '.pdf', metadata, index: rows.length });
    rows.push(null);
  }
  const buffers = pending.length && renderBatch ? await renderBatch(pending) : null;
  if (buffers && buffers.length !== pending.length) throw new Error('No se pudieron preparar todas las boletas.');
  for (const [index, entry] of pending.entries()) {
    const buffer = buffers ? buffers[index] : (await render(entry)).buffer;
    const id = await archive.save(buffer, entry.metadata, actor);
    rows[entry.index] = { id, ...entry.metadata }; generated++;
  }
  return { rows, generated };
}

// Render every missing half-sheet in one Chromium pass, then archive each
// original letter page separately. This avoids opening a browser page per worker.
export async function renderAttendanceSlipBatch(documents, render) {
  if (!documents.length) return [];
  const pages = documents.map(({ html }) => {
    const body = html.match(/<body>([\s\S]*)<\/body>/);
    if (!body) throw new Error('Formato de boleta no valido.');
    return '<div class="batch-slip-page">' + body[1] + '</div>';
  }).join('');
  const html = documents[0].html.replace('</head>', '<style>.batch-slip-page{break-after:page}.batch-slip-page:last-child{break-after:auto}</style></head>')
    .replace(/<body>[\s\S]*<\/body>/, '<body>' + pages + '</body>');
  const result = await render({ html, fileName: 'Boletas-lote-' + crypto.randomUUID() + '.pdf' });
  const source = await PDFDocument.load(result.buffer);
  if (source.getPageCount() !== documents.length) throw new Error('Una boleta excedio su espacio. Revisa el formato antes de imprimir.');
  const buffers = [];
  for (let index = 0; index < source.getPageCount(); index++) {
    const single = await PDFDocument.create();
    const [page] = await single.copyPages(source, [index]); single.addPage(page);
    buffers.push(Buffer.from(await single.save()));
  }
  return buffers;
}
