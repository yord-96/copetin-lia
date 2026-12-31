import { contractDocumentMovement } from './contractDocumentMovement.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const date = value => {
  const key = String(value || '').slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key.split('-').reverse().join('/') : 'Sin fecha';
};

// Entries are already filtered by the Orders view. Keep every line separate:
// courtesy, combos and different service days may share the same product ID.
export function buildOrdersItemsReport({entries = [], from = '', to = '', catalog = []}) {
  const products = new Map(catalog.map(item => [String(item.id), item]));
  const sorted = entries.slice().sort((a,b) => String(a.contract.eventDate || '').localeCompare(String(b.contract.eventDate || ''))
    || String(a.contract.contractCode || '').localeCompare(String(b.contract.contractCode || ''), 'es', {numeric:true}));
  const groups = sorted.map(({contract, rental}) => {
    const source = contract.items?.length ? contract.items : rental?.items || [];
    const rows = source.map((line,index) => {
      const product = products.get(String(line.itemId));
      const movement = contractDocumentMovement(line, rental || {});
      const day = line.serviceDayLabel || line.serviceDate || '';
      const returned = movement.returned
        ? movement.returnedQty >= movement.quantity ? '✓' : `${movement.returnedQty}/${movement.quantity}`
        : '';
      return `<tr><td class="center">${index+1}</td><td>${escape(line.itemName || line.name || product?.name || 'Ítem sin nombre')}${day ? `<small>${escape(day)}</small>` : ''}</td><td class="center">${escape(line.quantity ?? 0)}</td><td class="center mark">${movement.delivered ? '✓' : ''}</td><td class="center mark">${returned}</td></tr>`;
    }).join('');
    return `<section><table>
      <colgroup><col style="width:6%"><col style="width:62%"><col style="width:12%"><col style="width:7%"><col style="width:13%"></colgroup>
      <thead><tr><th colspan="5" class="contract-head"><div><b>CONTRATO ${escape(contract.contractCode || contract.id)}</b><span>Evento: ${date(contract.eventDate)}</span><span>${escape(contract.status || '')}</span></div><div>${escape(contract.customerName || 'Sin cliente')}</div><div class="details">Lugar: ${escape(contract.address || contract.eventLocation || rental?.address || 'Sin ubicación')} · Responsable: ${escape(contract.responsibleName || 'Sin responsable')}</div></th></tr>
      <tr><th>N°</th><th>ÍTEM</th><th>CANT.</th><th>E</th><th>DEV</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5">Sin ítems registrados.</td></tr>'}</tbody>
    </table></section>`;
  }).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte de ítems por contrato</title><style>
    /* In landscape the trailing edge may be on the left. Keep the content
       within the rightmost 330 mm if the driver assumes a longer sheet. */
    @page { size: landscape; margin: 7mm 0; }
    * { box-sizing:border-box }
    body { font:7pt Arial,sans-serif; color:#111; margin:0 }
    @media print {
      body { width:100%; max-width:330mm; margin-left:auto; padding-inline:8mm }
      body[data-paper="full"] { max-width:none }
    }
    h1 { font-size:11pt; margin:0 0 4px }
    header { margin-bottom:7px }
    .contracts { column-count:3; column-gap:3.5mm; column-fill:auto }
    @media screen {
      body { padding:12px }
      .contracts { column-fill:balance }
    }
    p { margin:4px 0 }
    section { margin-bottom:6px; break-inside:avoid-column; padding-inline:0.25mm }
    table { border-collapse:collapse; width:100%; table-layout:fixed; font:inherit }
    th,td { border:1px solid #555; padding:1.5px 3px; overflow-wrap:anywhere; vertical-align:middle }
    th { background:#e9eef3; font-size:6.5pt; print-color-adjust:exact; -webkit-print-color-adjust:exact }
    thead { display:table-header-group }
    tr { break-inside:avoid }
    tbody tr:nth-child(even) { background:#f7f7f7 }
    .center { text-align:center; padding-inline:1px }
    .mark { font-weight:bold; font-size:7pt }
    .contract-head { text-align:left; background:#dce5ee; font-size:8pt }
    .contract-head div { margin:2px 0 }
    .contract-head div:first-child { display:flex; justify-content:space-between; gap:4px; flex-wrap:wrap }
    .details { font-weight:normal; font-size:6.5pt }
    small { font-size:6pt; margin-left:3px }
    .legend { font-size:8pt; color:#444 }
    </style></head><body><header><h1>EL COPETÍN · REPORTE DE ÍTEMS POR CONTRATO</h1><p><b>Periodo:</b> ${from ? date(from) : 'Inicio'} al ${to ? date(to) : 'Fin'} · <b>${entries.length} contrato(s)</b></p><p class="legend">E: entrega registrada. DEV: devolución completa (✓) o cantidad devuelta / contratada. Casilla vacía: sin marca registrada.</p></header><main class="contracts">${groups || '<p>No hay contratos con los filtros seleccionados.</p>'}</main></body></html>`;
}
