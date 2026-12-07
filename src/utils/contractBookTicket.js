const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const amount = value => Number(value || 0).toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function buildContractBookTicket(report) {
  let previousDay;
  // Reception checks physical components individually, including combo items.
  const rows = (report.rows || []).filter(row => !row.isService).map(row => {
    const day = row.dayKey && row.dayKey !== previousDay ? `<tr class="day"><th colspan="3">${escape(row.dayLabel)} ${escape(row.dayDate || '')}</th></tr>` : '';
    previousDay = row.dayKey;
    return `${day}<tr><td>${escape(row.name)}${(row.issues || []).map(issue => `<small>${escape(issue.text)}</small>`).join('')}</td><td class="qty">${escape(row.quantity)}</td><td class="mark">${row.returned ? 'DEV' : ''}</td></tr>`;
  }).join('');
  const guarantee = Number(report.guaranteeBs) > 0 ? 'Garantía Bs ' + amount(report.guaranteeBs) : 'Sin garantía';
  const paid = report.servicePaidBs == null ? 'Pago por verificar' : 'Pagado Bs ' + amount(report.servicePaidBs);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Recepción de ítems ${escape(report.code)}</title><style>
    @page{size:80mm 297mm;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;width:80mm;background:white;color:black;font:10pt Arial,sans-serif;line-height:1.3}
    .ticket{width:72mm;margin:0 5mm 0 3mm;padding:4mm 0}h1{font-size:18pt;margin:0}h2{font-size:12pt;margin:1mm 0}header{text-align:center;border-bottom:1px dashed black;padding-bottom:3mm}header p{margin:1mm 0;font-size:10pt}header .contract-code{font-size:14pt;font-weight:700}
    .identity{padding:3mm 0}.identity p{margin:1mm 0;overflow-wrap:anywhere}.identity strong{display:block}.states{font-size:10pt;font-weight:bold;border-top:1px dashed black;border-bottom:1px dashed black;padding:2mm 0;margin-bottom:3mm}.states p{margin:1mm 0;font-size:10pt;font-weight:bold}.info-row{display:flex;justify-content:space-between;align-items:baseline;gap:3mm}.info-row>span{min-width:0;overflow-wrap:anywhere}.identity .info-row>strong{flex:1;min-width:0;overflow-wrap:anywhere}.event-date{flex-shrink:0;white-space:nowrap;font-size:10pt}
    table{width:100%;border-collapse:collapse;table-layout:fixed}th{text-align:left;font-size:9pt;border:1px solid black;padding:1.5mm 1mm}td{padding:2mm 1mm;vertical-align:top;border:1px solid black;overflow-wrap:anywhere;font-size:10pt}tr{break-inside:avoid}.qty{width:12mm;text-align:center;font-weight:bold;font-variant-numeric:tabular-nums}.mark{width:7mm;text-align:center;font-weight:bold}small{display:block;font-size:8pt;margin-top:1mm}.day th{padding-top:3mm} .legend{font-size:8pt;margin:2mm 0}
    .receipt{break-inside:avoid;border-top:1px dashed black;margin-top:4mm;padding-top:3mm}.write-line{border-bottom:1px solid black;height:9mm}.receipt p{margin:2mm 0 0;font-size:9pt}.signature{margin-top:4mm}footer{text-align:center;font-size:8pt;margin-top:3mm}
    </style></head><body><main class="ticket"><header><h1>El Copetín</h1><h2>RECEPCIÓN DE ÍTEMS</h2><p class="contract-code">CONTRATO ${escape(report.code)}</p></header><section class="identity"><div class="info-row"><strong>${escape(report.customer)}</strong><span class="event-date">${escape(report.eventDate)}</span></div><p>${escape(report.address)}</p></section><section class="states"><div class="info-row"><span>Contrato Bs ${amount(report.totalBs)}</span><span>${escape(paid)}</span></div><p>${escape(guarantee)}</p><div class="write-line"></div></section><table><colgroup><col><col style="width:12mm"><col style="width:9mm"></colgroup><thead><tr><th>ÍTEM</th><th class="qty">CANT.</th><th class="mark">DEV</th></tr></thead><tbody>${rows}</tbody></table><section class="receipt"><p>RECIBIDO POR:</p><div class="write-line"></div></section></main>
    <script>const pageStyle=document.createElement('style');pageStyle.textContent='@page{size:80mm '+Math.ceil(document.querySelector('.ticket').getBoundingClientRect().height*25.4/96+2)+'mm;margin:0}';document.head.appendChild(pageStyle);</script></body></html>`;
}
