import { createAttendanceVisibility, isAttendanceUserSuspended } from './attendanceVisibility.js';
import { buildAttendanceReportAnalysis, getAttendanceDateKey, shiftAttendanceDateKey, formatAttendanceSpan } from './attendanceAnalysis.js';
import { getAttendancePaymentCash } from './attendancePaymentCash.js';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const dateLabel = value => value.split('-').reverse().join('/');
const money = value => value == null ? '' : new Intl.NumberFormat('es-BO',{minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
export function buildWorkedHoursRegister(state, { dateFrom, dateTo, maxIntervalHours = 18, now = new Date() }) {
 const valid = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(new Date(value+'T12:00:00Z').getTime()) && new Date(value+'T12:00:00Z').toISOString().slice(0,10) === value;
 if (!valid(dateFrom) || !valid(dateTo) || dateFrom > dateTo) throw Object.assign(new Error('Selecciona un periodo valido para el registro de horas.'),{statusCode:400});
 if (![12,16,18,24].includes(Number(maxIntervalHours))) throw Object.assign(new Error('Limite de horas no valido.'),{statusCode:400});
 const visible = createAttendanceVisibility(state.users);
 const from = shiftAttendanceDateKey(dateFrom,-2), to = shiftAttendanceDateKey(dateTo,2);
 const records = (state.attendanceRecords ?? []).filter(row => !row.deletedAt && visible(row) && (()=>{const date=getAttendanceDateKey(row.capturedAt ?? row.createdAt);return date>=from && date<=to;})());
 const analysis = buildAttendanceReportAnalysis({ records, calculationRecords:records,filters:{dateFrom,dateTo},maxIntervalHours:Number(maxIntervalHours),now });
 const people = new Map();
 for (const user of state.users ?? []) {
   if (isAttendanceUserSuspended(user) || user.deletedAt || ['inactive','inactivo','disabled','eliminado'].includes(String(user.status??'').toLowerCase()) || user.permissions?.attendanceEnabled===false) continue;
   people.set('id:'+user.id,{id:'id:'+user.id,name:user.fullName||user.username||'',days:0,minutes:0,calculated:false});
 }
 for (const day of analysis.journeys) {
   const row=people.get(day.personKey)??{id:day.personKey,name:day.userName,days:0,minutes:0,calculated:false};
   if (day.intervals.length) {row.days++;row.calculated=true;row.minutes+=day.intervals.reduce((sum,interval)=>sum+interval.minutes,0);}
   people.set(day.personKey,row);
 }
 const users = new Set((state.users??[]).map(user=>'id:'+user.id));
 const rows=[...people.values()].filter(row=>row.name).sort((a,b)=>a.name.localeCompare(b.name,'es')).map(row=>{
   const cash=users.has(row.id)?getAttendancePaymentCash(state,{personKey:row.id,dateFrom,dateTo}):null;
   return {...row,days:row.calculated?row.days:null,hours:row.calculated?formatAttendanceSpan(row.minutes)+':00':'',advances:cash?.movements.some(item=>item.kind==='advance')?cash.advances:null};
 });
 return {dateFrom,dateTo,rows,maxIntervalHours:Number(maxIntervalHours)};
}
export function buildWorkedHoursRegisterHtml(report,{logoUrl='/imagenes/logo_el_copetin_redisenado.png'}={}) {
 const {dateFrom,dateTo,rows}=report;
 const sameMonth=dateFrom.slice(0,7)===dateTo.slice(0,7), sameYear=dateFrom.slice(0,4)===dateTo.slice(0,4);
 const month = date => new Intl.DateTimeFormat('es-BO',{month:'long',timeZone:'UTC'}).format(new Date(date+'T12:00:00Z')).toUpperCase();
 const chunks=[rows];
 return '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Registro de horas trabajadas</title><style>'+`
 @page{size:216mm 330mm;margin:10mm 8mm}*{box-sizing:border-box}body{margin:0;color:#111;background:white;font-family:Arial,Helvetica,sans-serif;font-size:10pt}.sheet{display:block;position:relative}header{display:flex;align-items:center;justify-content:space-between;gap:8mm;margin-bottom:5mm}h1{font-size:14pt;text-align:center;margin:0 0 6mm;letter-spacing:.3px}.meta{line-height:1.6;font-size:10pt}.meta b{display:inline-block;min-width:24mm}header img{width:62mm;height:auto;max-height:28mm;object-fit:contain}.period{display:flex;justify-content:space-between;max-width:150mm;margin:0 0 5mm;font-size:10pt}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:.25mm solid #333}th{padding:2mm .8mm;height:16mm;text-align:center;font-size:7.2pt;line-height:1.3;overflow-wrap:anywhere}td{height:7mm;padding:1mm .8mm;font-size:9pt;text-align:center;overflow-wrap:anywhere}td.name{text-align:left}thead{display:table-header-group}tr{break-inside:avoid}footer{margin-top:3mm;font-size:8pt;display:flex;justify-content:space-between;color:#444}
 `+'</style></head><body>'+chunks.map((chunk,page)=>`<section class="sheet"><header><div><h1>REGISTRO DE HORAS TRABAJADAS</h1><div class="meta"><div><b>EMPRESA:</b> EL COPETIN</div><div><b>MES:</b> ${escape(sameMonth?month(dateFrom):month(dateFrom)+' - '+month(dateTo))}</div><div><b>A&#209;O:</b> ${escape(sameYear?dateFrom.slice(0,4):dateFrom.slice(0,4)+' - '+dateTo.slice(0,4))}</div></div></div><img src="${escape(logoUrl)}" alt="El Copetin"></header><div class="period"><b>PERIODO:</b><span>DEL &nbsp; ${dateLabel(dateFrom)}</span><span>AL &nbsp; ${dateLabel(dateTo)}</span></div><table><colgroup><col style="width:4%"><col style="width:24%"><col style="width:10%"><col style="width:11%"><col style="width:11%"><col style="width:10%"><col style="width:10%"><col style="width:10%"><col style="width:10%"></colgroup><thead><tr>${['N°','NOMBRE','DIAS TRABAJADOS','TOTAL HORAS TRABAJADAS','PAGO HORAS TRABAJADAS','PAGO HORAS EXTRA','TOTAL GANADO','ANTICIPOS','LIQUIDO PAGABLE'].map(text=>'<th>'+text+'</th>').join('')}</tr></thead><tbody>${chunk.map((row,index)=>`<tr><td>${page*30+index+1}</td><td class="name">${escape(row.name)}</td><td>${row.days??''}</td><td>${escape(row.hours)}</td><td></td><td></td><td></td><td>${money(row.advances)}</td><td></td></tr>`).join('')}</tbody></table><footer><span>Importes sin datos: completar a mano.</span><span>${rows.length} trabajadores</span></footer></section>`).join('')+'</body></html>';
}
