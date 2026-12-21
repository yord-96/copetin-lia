import { formatAttendanceSpan } from './attendanceAnalysis.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const money = value => new Intl.NumberFormat('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value.split('-').reverse().join('/') : value || 'Sin definir';
const cents = value => Math.round((value + Number.EPSILON) * 100) / 100;

export function formatPaymentHours(minutes) {
  const whole = Math.round(minutes || 0);
  const decimal = (whole / 60).toFixed(2).replace('.', ',');
  return formatAttendanceSpan(whole) + ' h ' + (whole % 3 === 0 ? '=' : '≈') + ' ' + decimal + ' h';
}

export function calculateAttendancePayment(person, draft) {
  if (!person) throw new Error('Selecciona una persona para generar su boleta.');
  const number = (field) => {
    const value = String(draft[field] ?? '').trim();
    const result = value ? Number(value) : 0;
    if (!Number.isFinite(result) || result < 0 || result > 100000000) throw new Error('Revisa los importes: deben ser números válidos y no negativos.');
    return result;
  };
  const workedMinutes = Math.max(0, Math.round(person.minutes || 0));
  const extraMinutes = Math.round(number('extraHours') * 60);
  if (extraMinutes > workedMinutes) throw new Error('Las horas extra no pueden superar las horas calculadas de asistencia.');
  const regularMinutes = workedMinutes - extraMinutes;
  const salaryValue = number(draft.mode === 'hourly' ? 'hourRate' : 'salary');
  const hasSalary = salaryValue > 0;
  const salary = hasSalary ? (draft.mode === 'hourly' ? cents(regularMinutes / 60 * salaryValue) : cents(salaryValue)) : null;
  const extras = cents(extraMinutes / 60 * number('extraRate'));
  const bonus = cents(number('bonus')), advances = cents(number('advances')), discounts = cents(number('discounts'));
  const earned = hasSalary ? cents(salary + extras + bonus) : null, deductions = cents(advances + discounts);
  if (earned !== null && deductions > earned) throw new Error('Los anticipos y descuentos superan el total ganado. Revisa los importes.');
  const net = earned === null ? null : cents(earned - deductions);
  const paid = String(draft.paid ?? '').trim() === '' ? null : cents(number('paid'));
  if (paid !== null && net !== null && paid > net) throw new Error('El total pagado no puede superar el total a pagar.');
  return { workedMinutes, regularMinutes, extraMinutes, salary, extras, bonus, advances, discounts, earned, deductions, net, paid };
}

export function buildAttendancePaymentSlip({ person, draft, filters, reference, slipNumber, allowBlankPosition = false }) {
  const totals = calculateAttendancePayment(person, draft);
  if (!allowBlankPosition && !draft.position?.trim()) throw new Error('Indica el cargo del trabajador.');
  if (!draft.representative?.trim()) throw new Error('Indica el nombre de quien representa a la empresa.');
  if (!draft.date) throw new Error('Indica la fecha de emisión.');
  const period = `${date(filters.dateFrom)} al ${date(filters.dateTo)}`;
  const rows = [['Salario / remuneración', totals.salary], ['Horas extra', totals.extras], ['Bono', totals.bonus], ['TOTAL GANADO', totals.earned, 'subtotal'], ['Anticipos', totals.advances], ['Descuentos', totals.discounts], ['TOTAL DESCUENTOS', totals.deductions, 'subtotal'], ['TOTAL PAGADO', totals.paid, 'paid']];
  const slip = `<article class="slip"><header><img src="/imagenes/logo_el_copetin_redisenado.png" alt="El Copetín"><div class="company-details"><b>NIT: 3788805012</b><span>Calle Batallón Colorados Nº 2357</span><span>Telf.: 4400661 - 4400662 - 4790909</span><span>Cochabamba - Bolivia</span></div><div><strong>BOLETA DE PAGO <span class="slip-number">N° ${slipNumber ?? "{{SLIP_NUMBER}}"}</span></strong><small>Expresado en bolivianos · ${escape(reference)}</small></div></header>
    <section class="identity"><div><small>CARGO</small><span>${escape(draft.position)}</span></div><div><small>TRABAJADOR/A</small><strong>${escape(person.name)}</strong></div><div><small>FECHA DE EMISIÓN</small><span>${escape(date(draft.date))}</span></div><div><small>PERÍODO</small><span>${escape(period)}</span></div></section>
    <div class="body"><aside><h2>RESUMEN DE ASISTENCIA</h2><dl><div><dt>Días con horas válidas</dt><dd>${person.workedDays ?? ''}</dd></div><div><dt>Horas ordinarias</dt><dd>${person.calculated === false ? '' : formatAttendanceSpan(totals.regularMinutes)}</dd></div><div><dt>Horas extra</dt><dd>${person.calculated === false ? '' : formatAttendanceSpan(totals.extraMinutes)}</dd></div><div class="hours-total"><dt>Total trabajado</dt><dd>${person.calculated === false ? '' : formatPaymentHours(totals.workedMinutes)}</dd></div></dl></aside>
    <table><thead><tr><th>Concepto</th><th>Importe (Bs)</th></tr></thead><tbody>${rows.map(([label, amount, className]) => `<tr class="${className || ''}"><td>${label}</td><td>${amount ? money(amount) : ''}</td></tr>`).join('')}</tbody></table></div>
    <p class="notes"><b>Observaciones:</b> ${escape(draft.notes || 'Sin observaciones.')}</p><footer><div><strong>${escape(draft.representative)}</strong><span>Representante de la empresa · Firma</span></div><div><strong>${escape(person.name)}</strong><span>Trabajador/a · Firma de conformidad</span></div></footer></article>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Boleta de pago - ${escape(person.name)}</title><style>
    @page{size:letter;margin:10mm}*{box-sizing:border-box}body{margin:0;color:#24313c;background:white;font:12px Arial,sans-serif}.slip{height:129mm;border:1px solid #bac1c5;border-radius:6px;padding:5mm;display:flex;flex-direction:column;break-inside:avoid}header{display:flex;align-items:center;justify-content:space-between;gap:4mm;border-bottom:2px solid #ad783c;padding-bottom:2mm}header img{width:35mm;height:16mm;object-fit:contain}header>div{display:flex;flex-direction:column;align-items:flex-end;gap:3px}header .company-details{align-items:flex-start;gap:3px;font-size:11px;line-height:1.35;white-space:nowrap}header strong{font-size:19px;white-space:nowrap;letter-spacing:.3px}.slip-number{color:#c41520}header small{font-size:11px}.identity{display:grid;grid-template-columns:1fr 1.25fr;gap:2mm 5mm;padding:2mm 0}.identity>div{display:flex;flex-direction:column;gap:3px;min-width:0}.identity small{font-size:10px;color:#647078}.identity strong,.identity span{overflow-wrap:anywhere}.body{display:grid;grid-template-columns:1fr 1.25fr;gap:5mm}table{width:100%;border-collapse:collapse;font-size:12px}th{background:#263c4c;color:white;text-align:left;font-size:11px}th,td{padding:.8mm 2mm;border-bottom:1px solid #dfe3e6}th:last-child,td:last-child{text-align:right;white-space:nowrap;width:35%;border-left:1px solid #aab4bb}.subtotal{font-weight:bold;background:#f1f3f4}.total{background:#f6ebd8;font-weight:bold}.paid{font-weight:bold}aside{border:1px solid #dde2e4;border-radius:4px;padding:3mm}h2{font-size:11px;letter-spacing:.6px;margin:0 0 3mm}dl{margin:0}dl>div{display:flex;justify-content:space-between;gap:4mm;padding:1.7mm 0}dd{margin:0;font-weight:bold;white-space:nowrap}.hours-total{border-top:1px solid #bfc7cb;margin-top:1mm}aside p{font-size:11px;line-height:1.4;margin:2mm 0 0}.notice{color:#80521c}.notes{font-size:11px;margin:2mm 0;min-height:5mm;max-height:12mm;overflow-wrap:anywhere;white-space:pre-wrap}footer{display:grid;grid-template-columns:1fr 1fr;gap:15mm;margin-top:auto;padding-top:3mm}footer{flex-shrink:0;position:relative;top:-2mm}footer>div{border-top:1px solid #65717a;padding-top:2mm;text-align:center;display:flex;flex-direction:column;gap:2px}footer strong{font-size:12px;overflow-wrap:anywhere}footer span{font-size:10px;color:#647078}@media print{*{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
  </style></head><body>${slip}</body></html>`;
}
