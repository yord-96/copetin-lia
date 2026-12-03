import { filterAttendanceReportRecords, formatAttendanceDate, formatAttendanceTime, getAttendancePersonKey, getAttendanceRecordMs } from './attendanceAnalysis.js';
import { validateSlipPrintPeriod } from './attendanceSlipBatch.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const dateLabel = value => value.split('-').reverse().join('/');

export function buildAttendanceBasicReport(records, { dateFrom, dateTo, type = 'all', query = '' }) {
  validateSlipPrintPeriod({ dateFrom, dateTo });
  if (!['all', 'entrada', 'salida'].includes(type)) throw Object.assign(new Error('Selecciona un tipo de marca válido.'), { statusCode: 400 });
  const selected = filterAttendanceReportRecords((records ?? []).filter(row => !row.deletedAt && Number.isFinite(getAttendanceRecordMs(row))), { dateFrom, dateTo, type, query });
  const groups = new Map();
  for (const record of selected) {
    const key = getAttendancePersonKey(record);
    const group = groups.get(key) ?? { key, name: record.userName || 'Sin nombre', records: [] };
    group.records.push({ date: formatAttendanceDate(record.capturedAt ?? record.createdAt), time: formatAttendanceTime(record.capturedAt ?? record.createdAt), type: record.type });
    groups.set(key, group);
  }
  return { dateFrom, dateTo, type, query, total: selected.length, workers: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'es') || a.key.localeCompare(b.key)) };
}

export function buildAttendanceBasicReportHtml(report) {
  const filters = [report.type === 'entrada' ? 'Solo entradas' : report.type === 'salida' ? 'Solo salidas' : 'Entradas y salidas', report.query ? `Búsqueda: ${report.query}` : 'Todos los trabajadores con marcas'];
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte básico de asistencia</title><style>
  @page { size: letter portrait; margin: 10mm; }
  * { box-sizing: border-box; } body { margin: 0; font-family: Arial, sans-serif; color: #172839; font-size: 8pt; }
  h1 { margin: 0 0 4px; font-size: 13pt; } .period { margin: 0 0 4px; font-size: 10pt; font-weight: bold; }
  .summary { margin: 0 0 3px; } .note { font-size: 8pt; margin: 4px 0 8px; line-height: 1.2; }
  .workers { column-count: 2; column-gap: 7mm; }
  table { width: 100%; border-collapse: collapse; margin: 0 0 5px; table-layout: fixed; break-inside: avoid; }
  thead { display: table-header-group; } tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { padding: 2px 6px; text-align: left; border-bottom: 1px solid #b9c4cb; font-size: 8pt; }
  .worker th { font-size: 10pt; background: #e8eef2; color: #172839; padding: 4px 6px; overflow-wrap: anywhere; }
  .columns th { font-size: 8pt; border-bottom: 1px solid #172839; }
  td { font-variant-numeric: tabular-nums; } .time { font-size: 9pt; font-weight: bold; }
  </style></head><body><h1>El Copetín - Reporte básico de asistencia</h1>
  <p class="period">${dateLabel(report.dateFrom)}${report.dateTo !== report.dateFrom ? ` al ${dateLabel(report.dateTo)}` : ''}</p>
  <p class="summary">${report.workers.length} trabajador(es) con marcas. ${report.total} marca(s).</p>
  <p class="summary">${filters.map(escape).join('. ')}.</p>
  <p class="note">Horas de Bolivia (24 horas, con segundos). Cada fila muestra una marca registrada. Los espacios vacíos indican que esa fila corresponde al otro tipo de marca. No se emparejan ni se completan marcas faltantes.</p>
  <div class="workers">${report.workers.map(worker => `<table><thead><tr class="worker"><th colspan="3">${escape(worker.name)}</th></tr><tr class="columns"><th>Fecha</th><th>Entrada</th><th>Salida</th></tr></thead><tbody>${worker.records.map(record => `<tr><td>${escape(record.date)}</td><td class="time">${record.type === 'entrada' ? escape(record.time) : ''}</td><td class="time">${record.type === 'salida' ? escape(record.time) : ''}</td></tr>`).join('')}</tbody></table>`).join('')}</div>
  ${report.total ? '' : '<p>Sin marcas en el rango seleccionado.</p>'}</body></html>`;
}
