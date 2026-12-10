import { contractServiceAppliesToGroup, selectedLincolnContractServices } from '../../../shared/lincolnContractServices.js';
import { lincolnPackageDayTotals } from '../../../shared/lincolnEventDays.js';
const money = value => new Intl.NumberFormat('es-BO',{style:'currency',currency:'BOB'}).format(value);
export default function LincolnEventDaysPreview({days}) {
  return days.map(day=>{
    const groups=(day.pricingGroups ?? []).filter(group=>group.selected !== false && Number(group.guestCount)>0);
    const services=selectedLincolnContractServices(day.services ?? [],groups);
    const totals=lincolnPackageDayTotals(day);
    return <section className="lincoln-event-day-annex" key={day.id}>
      <h3>{day.eventDate.split('-').reverse().join('/')} · {day.packageName}</h3><p>{day.roomName} · {day.startTime || 'Hora por definir'} · {day.durationHours} h</p>
      <table><thead><tr><th>Servicios incluidos</th>{groups.map(group=><th key={group.id || group.variantId}>{group.name}</th>)}</tr></thead><tbody>
      {services.map(line=><tr key={line.id}><td>{line.description}</td>{groups.map(group=><td key={group.id || group.variantId}>{contractServiceAppliesToGroup(line,group) ? '✓' : ''}</td>)}</tr>)}
      <tr><th>Costo por persona</th>{groups.map(group=><td key={group.id || group.variantId}>{money(group.pricePerPersonBs)}</td>)}</tr>
      <tr><th>Invitados</th>{groups.map(group=><td key={group.id || group.variantId}>{group.guestCount}</td>)}</tr></tbody></table>
      {(day.extras ?? []).filter(line=>line.selected).map(line=>{const guests=groups.filter(group=>contractServiceAppliesToGroup(line,group)).reduce((sum,group)=>sum+Number(group.guestCount),0);const quantity=Number(line.quantity ?? 1)*(line.costMode==='per_person'?guests:1);return <p key={line.id}>{line.description} · {quantity} × {money(line.unitCostBs)} = {money(quantity*Number(line.unitCostBs))}</p>;})}
      <p>{totals.discountBs>0 ? `Descuento: ${money(totals.discountBs)} · ` : ''}<strong>Importe: {money(totals.totalBs)}</strong></p>
    </section>;
  });
}
