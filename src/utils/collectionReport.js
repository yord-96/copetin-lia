const escapeText = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[ch]);
const dateLabel = value => /^(\d{4})-(\d\d)-(\d\d)/.test(value)
  ? value.slice(0,10).split('-').reverse().join('/') : '—';
const number = new Intl.NumberFormat('es-BO', {minimumFractionDigits:2,maximumFractionDigits:2});
export const collectionMoney = cents => 'Bs ' + number.format(cents/100);

export function collectionGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const rent = row.customerCreditBs > 0.009 ? 0 : Math.max(0,toCents(row.dueBs));
    const damage = Math.max(0,toCents(row.damagePendingBs));
    const cents = rent + damage;
    if (row.status !== 'aprobado' || row.cancellationSettlement ||
        !Number.isSafeInteger(cents) || cents <= 0) continue;
    const name = String(row.customerName || '').trim() || 'Cliente sin nombre';
    const phone = String(row.customerPhone || '').trim();
    const key = JSON.stringify([row.clientId || null,name.toLowerCase(),phone.replace(/\D/g,''),row.clientId || phone ? null : row.id]);
    if (!groups.has(key)) groups.set(key,{key,name,phone,lines:[],total:0});
    const group = groups.get(key);
    group.lines.push({code:row.contractCode,date:row.eventDate,summary:row,rent,damage,cents});
    group.total += cents;
  }
  return [...groups.values()];
}

const toCents = value => Math.round(Number(value ?? 0)*100);
const amount = cents => number.format(cents/100);
const detail = (name,qty,unit,total,kind='detail') => ({kind,name,qty,unit,total});
function renderRow({kind,name,qty,unit,total,date,code}) {
  if(kind==='contract') return `<tr class="contract"><td>${dateLabel(date)}</td><td>${escapeText(code)}</td><td colspan="5">${escapeText(name)}</td></tr>`;
  if(kind==='replacement') return '<tr class="replacement"><td></td><td></td><td colspan="5">REPOSICIÓN</td></tr>';
  return `<tr><td></td><td></td><td>${escapeText(name)}</td><td>${escapeText(qty)}</td><td>${unit==null?'':amount(unit)}</td><td>${amount(total)}</td><td></td></tr>`;
}
function contractBlock(line,book) {
  const {summary,rent,damage,cents}=line;
  const days=new Map();
  const replacements=[];
  for(const row of book.rows){
    const key=row.dayKey || '';
    if(!days.has(key)) days.set(key,{label:row.dayLabel,date:row.dayDate,rows:[],total:0});
    const day=days.get(key);
    day.rows.push(detail(row.name,row.quantity,toCents(row.unitPriceBs),toCents(row.totalBs)));
    day.total+=toCents(row.totalBs);
    for(const issue of row.issues || []){
      for(const part of issue.parts || []){
        replacements.push({name:row.name+' · '+part.label, ...part});
      }
    }
  }
  if(!days.size) days.set('',{rows:[],total:0});
  const rows=[];
  for(const day of days.values()){
    const label=[summary.customerName,day.label].filter(Boolean).join(' · ');
    rows.push({kind:'contract',date:day.date||line.date,code:line.code,name:label},...day.rows);
    if(days.size>1) rows.push(detail('Subtotal del día','',null,day.total,'dayTotal'));
  }
  const service=toCents(book.totalBs);
  const transport=toCents(book.deliveryFeeBs);
  const discount=toCents(book.discountBs);
  const products=[...days.values()].reduce((sum,d)=>sum+d.total,0);
  if(discount) rows.push(detail('Descuento general','',null,-discount));
  if(transport) rows.push(detail('Transporte','',null,transport));
  const difference=service-products+discount-transport;
  if(difference) rows.push(detail(products?'Diferencia con el total contratado':'Servicio contratado','',null,difference));
  if(service>rent) rows.push(detail('Pagos y créditos aplicados al alquiler','',null,rent-service));
  if(service<rent) throw new Error('Revisa el saldo del contrato '+line.code+' antes de enviarlo.');
  if(damage){
    rows.push({kind:'replacement'});
    const charged=toCents(summary.damageChargeBs);
    const partsTotal=replacements.reduce((sum,r)=>sum+toCents(r.totalBs),0);
    if(partsTotal && partsTotal===charged && charged>=damage){
      for(const r of replacements) rows.push(detail(r.name,r.quantity,toCents(r.unitPriceBs),toCents(r.totalBs)));
      if(charged>damage) rows.push(detail('Reposición cubierta por pagos o garantía','',null,damage-charged));
    }else rows.push(detail('Daños y faltantes pendientes','',null,damage));
  }
  return {rows,code:line.code,cents};
}
function renderBlock({rows,code,cents}) {
  return `<tbody>${rows.map(renderRow).join('')}<tr class="subtotal"><td colspan="6">TOTAL PENDIENTE · CONTRATO ${escapeText(code)}</td><td>${amount(cents)}</td></tr></tbody>`;
}

export function collectionReport(groups,from,to,books) {
  const lines = groups.flatMap(group=>group.lines).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  const total = lines.reduce((sum,line)=>sum+line.cents,0);
  const names = [...new Set(groups.map(g=>g.name))];
  const client = names.find(name=>names.every(other=>other===name ||
    other.toLowerCase().startsWith(name.toLowerCase()+','))) || names.join(' · ');
  const today = new Intl.DateTimeFormat('es-BO',{timeZone:'America/La_Paz',day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date());
  const period = from && to ? dateLabel(from)+' al '+dateLabel(to) : from ? 'Desde '+dateLabel(from) : to ? 'Hasta '+dateLabel(to) : 'Todas las fechas';
  const blocks=lines.map(line=>contractBlock(line,books.get(line.summary)));
  return {
    reportData:{blocks,client,today,period,total},
    kind:'collection-report',title:'Reporte de cobro · '+client,mimeType:'text/html',
    fileName:'Cobro - '+client.replace(/[^\p{L}\d .-]/gu,' ').slice(0,75),
    html:`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte de cobro</title>
<style>
@page{size:Letter portrait;margin:11mm 10mm}
*{box-sizing:border-box}body{margin:0;background:#e6e8eb;color:#111;font:13px Arial,sans-serif;print-color-adjust:exact;-webkit-print-color-adjust:exact}
main{margin:12px auto;background:white;max-width:900px;padding:28px}
header,section{display:flex;justify-content:space-between;align-items:center;gap:10px}
header{text-align:right;border-bottom:2px solid #1b405b;color:#1b405b}
.brand{display:flex;align-items:center;text-align:left;gap:9px}
.brand svg{display:block;width:58px;height:64px;align-self:flex-end}
.brand strong{display:block;font:bold italic 35px/1 Georgia,'Times New Roman',serif;letter-spacing:-1.4px}
.brand small{font:bold 9px/1 Arial,sans-serif;letter-spacing:1.55px;color:#266477;margin:5px 0 0 2px}
h1{font: bold 22px Arial;margin:0 0 4px;color:#163957}
section{padding:10px 0}section div:last-child{flex-shrink:0;text-align:right}
small{display:block;font:bold 10px Arial;color:#294764;letter-spacing:1px;margin-bottom:3px}
table{border-collapse:collapse;width:100%;table-layout:fixed;font:10pt/1.15 Arial;font-variant-numeric:tabular-nums}
th,td{border:1px solid #343d41;padding:3px 5px;overflow-wrap:anywhere}
th{color:white;background:#1b405b;font-size:9pt}
td:nth-child(n+4),.subtotal td:last-child,.grand td:last-child{text-align:right}
tr{break-inside:avoid}thead{display:table-header-group}
tbody{break-inside:avoid}
.contract,.replacement{break-after:avoid;text-align:center;font-weight:bold}
.contract{background:#b9dfe8}.contract td:last-child{text-align:left}
.replacement{color:#bd1515}.subtotal,.grand{break-before:avoid;font-weight:bold;text-align:center}
.subtotal{background:#dce7f1}.grand{background:#fff024;font-size:11pt}
.grand td{padding:7px 4px}.grand td:first-child{color:#aa0e0e}
@media print{body{background:white}main{margin:0;padding:0;max-width:none}}
@media screen and (max-width:720px){main{padding:10px;min-width:690px}}
</style></head><body><main>
<header>
<div class="brand">
  <svg viewBox="0 0 58 64" fill="none" aria-hidden="true">
    <path d="M10 21Q19 16 28 20T48 18L28 42Z" fill="#89cede"/>
    <path d="M3 12H53L28 42ZM28 42V56Q28 62 15 63H41Q28 62 28 56" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="M31 26L51 2" stroke="#1b405b" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="36" cy="20" r="4.3" fill="#1b405b" stroke="white" stroke-width="1.2"/>
    <path d="M11 0Q12 5 17 5Q12 6 11 11Q10 6 5 5Q10 5 11 0Z" fill="#31829a"/>
  </svg>
  <div><strong>El Copetín</strong><small>ALQUILER PARA EVENTOS</small></div>
</div>
<div><h1>Reporte de cobro</h1>Emitido el ${today}</div></header>
<section><div><small>CLIENTE</small><b>${escapeText(client)}</b></div><div><small>FECHAS DE EVENTO</small>${period}</div></section>
<table><colgroup><col style="width:12%"><col style="width:10%"><col style="width:33%"><col style="width:8%"><col style="width:11%"><col style="width:12%"><col style="width:14%"></colgroup>
<thead><tr><th>Fecha</th><th>Contrato</th><th>Descripción</th><th>Cant.</th><th>P. unit.</th><th>Importe</th><th>Saldo</th></tr></thead>
${blocks.map(renderBlock).join('')}
<tbody><tr class="grand"><td colspan="6">TOTAL A CANCELAR (Bs)</td><td>${amount(total)}</td></tr></tbody>
</table>
</main></body></html>`,
  };
}
