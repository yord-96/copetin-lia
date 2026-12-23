const escape = value => String(value ?? '').replace(/[&<>]/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;'}[c]));
const date = value => value ? value.split('-').reverse().join('/') : 'Sin fecha';
const price = new Intl.NumberFormat('es-BO', {minimumFractionDigits:2, maximumFractionDigits:2});

export function buildItemSearchPrint({rows, query, movementLabel, from, to}) {
  const contracts = new Set(rows.map(row => row.contractId)).size;
  const units = rows.reduce((total, row) => total + row.quantity, 0);
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
    <title>El Copetín - Búsqueda de ítems</title><style>
    @page{size:letter landscape;margin:9mm}
    *{box-sizing:border-box;print-color-adjust:exact;-webkit-print-color-adjust:exact}
    body{margin:0;font:8pt/1.25 Arial,sans-serif;color:#17283b;overflow-wrap:anywhere}
    header{display:flex;align-items:baseline;justify-content:space-between;border-bottom:2px solid #b07a38;padding-bottom:4px}
    h1{font-size:12pt;margin:0}p{margin:5px 0}
    table{border-collapse:collapse;table-layout:fixed;width:100%}
    th,td{border:1px solid #748292;padding:4px;vertical-align:top;text-align:left}
    thead{display:table-header-group}th{background:#dce7f2;vertical-align:middle}
    tr{break-inside:avoid}tbody tr:nth-child(even){background:#f3f6fa}
    small{display:block;font-size:7pt;color:#384959;margin-top:2px}
    td:nth-child(2),td:nth-child(3),td:nth-child(4){text-align:center}
    td:nth-child(5){text-align:right;font-variant-numeric:tabular-nums}
    .summary{display:flex;justify-content:space-between;gap:10px;margin:6px 0}
    </style></head><body>
    <header><h1>EL COPETÍN · Ítems por contrato</h1><b>${from ? escape(date(from)) : 'Inicio'} al ${to ? escape(date(to)) : 'Fin'}</b></header>
    <p>Búsqueda: <b>${escape(query.trim() || 'Todos los ítems')}</b> · Entrega / devolución: <b>${escape(movementLabel)}</b></p>
    <div class="summary"><b>${rows.length} líneas · ${contracts} contratos · ${units} unidades</b><span>E = entrega registrada · DEV = devuelto / contratado</span></div>
    <table><colgroup>${[20,5,3,6,8,9,14,8,17,10].map(width => `<col style="width:${width}%">`).join('')}</colgroup>
    <thead><tr><th>Ítem / código</th><th>Cant.</th><th>E</th><th>DEV</th><th>Precio unit. (Bs)</th><th>Contrato / estado</th><th>Cliente / teléfono</th><th>Evento</th><th>Lugar</th><th>Responsable</th></tr></thead>
    <tbody>${rows.map(row => `<tr>
      <td><b>${escape(row.name)}</b><small>${escape([row.sku,row.day].filter(Boolean).join(' · '))}</small></td>
      <td>${escape(row.quantity)}</td><td>${row.delivered ? 'Sí' : '—'}</td>
      <td>${row.returned ? escape(row.returnedQty + '/' + row.quantity) : '—'}</td>
      <td>${price.format(row.unitPriceBs)}</td><td><b>${escape(row.code)}</b><small>${escape(row.status)}</small></td>
      <td>${escape(row.customer)}<small>${escape(row.phone)}</small></td><td>${escape(date(row.eventDate))}</td>
      <td>${escape(row.address || 'Sin ubicación')}</td><td>${escape(row.responsible || 'Sin responsable')}</td>
    </tr>`).join('')}</tbody></table></body></html>`;
}
