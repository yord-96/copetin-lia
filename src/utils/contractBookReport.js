
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const amount = value => Number(value || 0).toLocaleString('es-BO', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

export function prepareContractBookReport({rows = [], totalBs, guaranteeBs}) {
  // Each component is physical inventory. Equal quantities in a combo do not
  // make two different products one line (10 yellow + 10 red are 20 chairs).
  const compact = rows.map(row => ({...row, names: [row.name], issues: [...row.issues]}));

  const replacementBs = rows.reduce(
    (sum, row) =>
      sum + row.issues.reduce(
        (total, issue) => total + issue.chargeBs,
        0
      ),
    0
  );

  // TOTAL GENERAL: alquiler + reposición + garantía
  const grandTotalBs =
    Number(totalBs || 0) +
    Number(replacementBs || 0) +
    Number(guaranteeBs || 0);

  return {compact, replacementBs, grandTotalBs};
}

export function buildContractBookReport({
  code,
  documentLabel = 'CONTRATO',
  customer,
  eventDate,
  address,
  guaranteeBs,
  rows,
  subtotalBs,
  itemDiscountsBs = 0,
  discountBs,
  discountPercent,
  deliveryFeeBs,
  totalBs,
  economic
}) {
  const {compact, replacementBs, grandTotalBs} = prepareContractBookReport({rows,totalBs,guaranteeBs});

  const dayTotals = new Map();
  compact.forEach(row => { if (row.dayKey) dayTotals.set(row.dayKey, (dayTotals.get(row.dayKey) || 0) + Number(row.totalBs || 0)); });
  let previousDay = null;
  const body = compact.map((row, index) => {
    const header = row.dayKey && row.dayKey !== previousDay ? `<tr class="book-day"><th colspan="6">${escape(row.dayLabel)}${row.dayDate ? ` - ${escape(row.dayDate.split('-').reverse().join('/'))}` : ''} - SUBTOTAL Bs ${amount(dayTotals.get(row.dayKey))}</th></tr>` : '';
    previousDay = row.dayKey;
    return `${header}

    <tr>
      <td class="index">${index + 1}</td>
      <td class="description">${escape(row.names.join(' + '))}</td>
      <td class="number">${escape(row.quantity)}</td>
      <td class="number">${amount(row.unitPriceBs)}</td>
      <td class="number">${amount(row.totalBs)}</td>
      <td class="returns">${
        row.issues.length
          ? row.issues.map(issue =>
              `<span class="issue">${escape(issue.text)}</span>`
            ).join('<br>')
          : row.returned
            ? '<span class="returned">DV</span>'
            : ''
      }</td>
    </tr>
  `; }).join('');

  const movements = economic?.movements ?? [];
  const deposits = new Set(movements.filter(row => row.kind === 'deposit' && row.id).map(row => row.id));
  const allocations = new Map();
  const history = movements.filter(row => {
    if (row.kind !== 'guarantee' || !deposits.has(row.sourceDepositId)) return true;
    allocations.set(row.sourceDepositId, (allocations.get(row.sourceDepositId) || 0) + row.amountBs);
    return false;
  });
  const renderMovement = row => {
    const parts = row.payments ?? [];
    const payment = parts.map(part => escape(part.method) +
      (part.amountBs == null ? '' : ' · ' + amount(part.amountBs))).join('<br>');
    const receipt = parts.map(part => part.code).filter(Boolean).map(escape).join('<br>');
    const reserved = allocations.get(row.id);
    const detail = [
      row.kind === 'deposit' ? 'Pago' : escape(row.type),
      escape(row.note),
      reserved ? 'Incluye Bs ' + amount(reserved) + ' de garantía' : '',
      row.author ? 'Reg. ' + escape(row.author) : '',
    ].filter(Boolean).join('<br>');
    return `<tr><td>${escape(row.date)}</td><td>${detail}</td><td><b>${payment || '—'}</b></td>
      <td>${receipt || escape(row.status)}</td><td class="number">${row.amountBs == null ? '—' : amount(row.amountBs)}</td></tr>`;
  };
  const pending = economic ? [
    ['Servicio', economic.servicePendingBs], ['Garantía', economic.guaranteePendingBs], ['Daños y faltantes', economic.damagePendingBs]
  ].filter(([, value]) => value > 0.005) : [];
  const singleBalance = pending.length === 1 && economic.status.startsWith('TOTAL PENDIENTE')
    && Math.abs(pending[0][1] - economic.totalPendingBs) < 0.005;
  const economicHtml = economic ? `<section class="book-economic">
    <div class="economic-heading"><b>ESTADO ECONÓMICO DEL CONTRATO</b><strong>${singleBalance ? 'Por cobrar · ' + pending[0][0] + ' Bs ' + amount(economic.totalPendingBs) : escape(economic.status)}</strong></div>
    <div class="economic-summary">
      <span>Servicio pagado <b>Bs ${amount(economic.servicePaidBs)}</b></span>
      <span>Garantía pagada <b>Bs ${amount(economic.guaranteePaidBs)}</b></span>
      ${economic.refundedBs > 0 ? '<span>Devuelto <b>Bs ' + amount(economic.refundedBs) + '</b></span>' : ''}
    </div>
    ${!singleBalance && pending.length && economic.totalPendingBs > 0 ? '<div class="pending">Por cobrar · ' + pending.map(([label, value]) => label + ' Bs ' + amount(value)).join(' · ') + '</div>' : ''}
    <table class="economic-history"><colgroup><col style="width:19%"><col style="width:32%"><col style="width:19%"><col style="width:16%"><col style="width:14%"></colgroup>
      <thead><tr><th>FECHA Y HORA</th><th>MOVIMIENTO Y DETALLE</th><th>MEDIO DE PAGO</th><th>RECIBO / ESTADO</th><th>IMPORTE Bs</th></tr></thead>
      <tbody>${history.map(renderMovement).join('') || '<tr><td colspan="5">Sin movimientos económicos registrados.</td></tr>'}</tbody>
    </table>
  </section>` : '';

  const dayStyle = '<style>.book-day th{text-align:left;background:#e6edf4;padding:5px 4px;font-weight:bold;break-after:avoid}</style>';
  const fontSize = compact.length > 35 ? '8pt' : '9pt';

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Reporte para libro - ${escape(code)}</title>

<style>
  @page {
    size: Letter portrait;
    margin: 9mm;
  }

  * {
    box-sizing: border-box;
  }

  html, body {
    margin: 0;
    padding: 0;
    background: #fff;
    color: #151515;
    font-family: Arial, sans-serif;
  }

  body {
    width: 185mm;
    max-width: 100%;
    margin: 0 auto;
    font-size: ${fontSize};
  }

  header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 12px;
    margin-bottom: 7px;
  }

  h1 {
    font-size: 12pt;
    margin: 0 0 3px;
  }

  header p {
    margin: 0;
    font-size: 8pt;
  }

  .code {
    text-align: right;
    white-space: nowrap;
    font-size: 10pt;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }

  th, td {
    border: 1px solid #555;
    padding: 3px 4px;
    line-height: 1.13;
    vertical-align: middle;
  }

  thead {
    display: table-header-group;
  }

  th {
    background: #e8e8e8;
    text-align: center;
    font-size: 8pt;
  }

  tr {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  .description {
    overflow-wrap: anywhere;
    text-transform: uppercase;
  }

  .index {
    text-align: center;
  }

  .number {
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .returns {
    text-align: center;
    font-size: 8pt;
    overflow-wrap: anywhere;
  }

  .issue {
    color: #a51c24;
    font-weight: bold;
  }

  .returned {
    color: #167345;
    font-weight: bold;
  }

  .summary {
    break-inside: avoid;
    margin-top: -1px;
  }

  .summary th {
    text-align: right;
    font-size: 9pt;
    font-style: italic;
    background: transparent;
  }

  .subtotal {
    background: #e3ecd8;
  }

  .transport {
    background: #fff0c5;
  }

  .total {
    background: #f7d778;
    font-weight: bold;
  }

  .replacement {
    background: #f2e6e6;
  }

  .grand {
    background: #dce8f0;
    font-weight: bold;
  }

  /* NUEVA FILA TOTAL GENERAL */
  .final-total {
    background: #dce8f0;
    font-weight: bold;
  }

  .final-total th {
    font-weight: bold;
  }

  .note {
    margin: 5px 0 0;
    font-size: 7pt;
    color: #555;
  }

  .book-economic { margin-top: 10px; }
  .economic-heading { display:flex; justify-content:space-between; gap:8px; margin-bottom:5px; font-size:9pt; break-after:avoid; }
  .economic-heading {background:#243e54;color:white;padding:6px;margin:0}
  .economic-summary {display:flex;justify-content:space-between;gap:5px;background:#edf3f6;padding:6px;font-size:8pt;break-after:avoid}
  .economic-summary b {white-space:nowrap}
  .book-economic .pending {background:#fff1cc;padding:5px;font-size:8pt;break-after:avoid}
  .economic-history tr {break-inside:avoid}
  .economic-history td {font-size:8pt;line-height:1.3;padding:4px;overflow-wrap:anywhere;vertical-align:top}

  @media print {
    th,
    .subtotal,
    .transport,
    .total,
    .replacement,
    .grand,
    .final-total {
      print-color-adjust: exact;
      -webkit-print-color-adjust: exact;
    }
  }
</style>
</head>

${dayStyle}
<body>

<header>
  <div>
    <h1>REPORTE PARA LIBRO</h1>

    <p>
      ${escape(customer)}
      ${eventDate ? ` · Evento: ${escape(eventDate)}` : ''}
    </p>

    <p style="margin-top:3px;overflow-wrap:anywhere">
      <b>DIRECCIÓN:</b>
      ${escape(address || 'Sin dirección registrada')}
    </p>
  </div>

  <div class="code">
    ${escape(documentLabel)} <b>${escape(code)}</b>
  </div>
</header>

<table>
  <colgroup>
    <col style="width:4%">
    <col style="width:44%">
    <col style="width:9%">
    <col style="width:12%">
    <col style="width:13%">
    <col style="width:18%">
  </colgroup>

  <thead>
    <tr>
      <th>N°</th>
      <th>DESCRIPCIÓN DEL PRODUCTO</th>
      <th>CANTIDAD</th>
      <th>COSTO<br>UNITARIO</th>
      <th>COSTO<br>TOTAL</th>
      <th>FALTANTES / DEVOLUCIÓN</th>
    </tr>
  </thead>

  <tbody>
    ${body || '<tr><td colspan="6">Sin ítems registrados.</td></tr>'}
  </tbody>
</table>

<table class="summary">

  <colgroup>
    <col style="width:69%">
    <col style="width:13%">
    <col style="width:18%">
  </colgroup>

  <tbody>

    <tr class="subtotal">
      <th>${Number(itemDiscountsBs) > 0 ? 'SUBTOTAL ANTES DE DESCUENTOS' : 'SUBTOTAL'}</th>
      <td class="number">${amount(Number(subtotalBs || 0) + Number(itemDiscountsBs || 0))}</td>
      <td class="returns" rowspan="${Number(itemDiscountsBs) > 0 ? 6 : 4}">
        TOTAL REPOSICIÓN<br>
        <b>${amount(replacementBs)}</b>
      </td>
    </tr>

    ${Number(itemDiscountsBs) > 0 ? `<tr><th>DESCUENTO POR ÍTEMS</th><td class="number">${amount(itemDiscountsBs)}</td></tr><tr class="subtotal"><th>SUBTOTAL NETO</th><td class="number">${amount(subtotalBs)}</td></tr>` : ''}
    <tr>
      <th>
        DESCUENTO${Number(itemDiscountsBs) > 0 ? ' GENERAL' : ''}${
          Number(discountPercent) > 0
            ? ` ${escape(discountPercent)}%`
            : ''
        }
      </th>
      <td class="number">${amount(discountBs)}</td>
    </tr>

    <tr class="transport">
      <th>TRANSPORTE</th>
      <td class="number">${amount(deliveryFeeBs)}</td>
    </tr>

    <tr class="total">
      <th>TOTAL ALQUILER</th>
      <td class="number">${amount(totalBs)}</td>
    </tr>

    ${economic && !replacementBs ? '' : `<tr class="grand">
      <th colspan="2">TOTAL ALQUILER + REPOSICIÓN</th>
      <td class="number">
        ${amount(Number(totalBs) + replacementBs)}
      </td>
    </tr>`}

    <tr>
      <th colspan="2">GARANTÍA (SEPARADA DEL ALQUILER)</th>
      <td class="number">${amount(guaranteeBs)}</td>
    </tr>

    <!-- NUEVA FILA -->
    <tr class="final-total">
      <th colspan="2">TOTAL GENERAL (INCLUYE GARANTÍA)</th>
      <td class="number">${amount(grandTotalBs)}</td>
    </tr>

  </tbody>
</table>

${economicHtml}

<p class="note">
  Importes en bolivianos. ${Number(itemDiscountsBs) > 0 ? 'Los precios e importes de los productos ya incluyen el descuento por ítem. ' : ''}DV: devolución completa registrada.
  Los espacios vacíos no confirman devolución.
  Resumen para archivo en libro.
</p>

</body>
</html>`;
}
