import { lincolnPackageDayTotals } from '../../../shared/lincolnEventDays.js';
import LincolnDiscountFields from './LincolnDiscountFields.jsx';
import './styles/lincoln-event-days.css';
const dateLabel = date => date ? date.split('-').reverse().join('/') : 'Fecha pendiente';
const money = value => new Intl.NumberFormat('es-BO',{style:'currency',currency:'BOB'}).format(value);
export default function LincolnEventDaysPicker({draft,days,activeIndex,rooms,onSelect,onAdd,onRemove,onChange}) {
  const multi = days.length > 1;
  return <section className="lincoln-event-days" aria-label="Fechas del evento">
    <header><div><h4>{multi ? 'Evento de varios días' : 'Fechas del evento'}</h4><p>{multi ? 'Elige una fecha para configurar sus invitados, paquete y adicionales.' : 'Puedes agregar otras fechas con su propia propuesta.'}</p></div><button type="button" onClick={()=>onAdd(false)} disabled={days.length>=30}>+ Agregar día</button></header>
    <div className="lincoln-event-day-tabs" role="tablist" aria-label="Elegir día">
      {days.map((day,index)=><button type="button" role="tab" aria-selected={index===activeIndex} key={day.id} onClick={()=>onSelect(index)}><strong>Día {index+1} · {dateLabel(day.eventDate)}</strong><span>{lincolnPackageDayTotals(day).guestCount} invitados · {day.packageName || 'Sin paquete'}</span><b>{money(lincolnPackageDayTotals(day).totalBs)}</b></button>)}
    </div>
    {multi ? <><div className="lincoln-event-day-heading"><strong>Editando día {activeIndex+1}</strong><div><button type="button" className="is-secondary" onClick={()=>onAdd(true)} disabled={days.length>=30}>Duplicar día</button><button type="button" className="is-secondary" onClick={onRemove}>Quitar día</button></div></div>
    <div className="lincoln-event-day-fields"><label>Fecha<input aria-label="Fecha del día" type="date" value={draft.eventDate || ''} onChange={e=>onChange('eventDate',e.target.value)}/></label><label>Hora de inicio<input aria-label="Hora del día" type="time" value={draft.startTime || ''} onChange={e=>onChange('startTime',e.target.value)}/></label><label>Duración (h)<input aria-label="Duración del día" type="number" min="1" value={draft.durationHours || ''} onChange={e=>onChange('durationHours',Number(e.target.value))}/></label><label>Salón<select aria-label="Salón del día" value={draft.roomId || ''} onChange={e=>{onChange('roomId',e.target.value);onChange('roomName',rooms.find(room=>room.id===e.target.value)?.name || '');}}><option value="">Seleccionar salón</option>{rooms.map(room=><option key={room.id} value={room.id}>{room.name}</option>)}</select></label></div>
    <details className="lincoln-event-day-discount"><summary>Descuento de esta fecha{lincolnPackageDayTotals(draft).discountBs > 0 ? ` · ${money(lincolnPackageDayTotals(draft).discountBs)}` : ''}</summary><div className="lincoln-event-day-fields is-discount"><LincolnDiscountFields draft={draft} onChange={onChange} baseBs={lincolnPackageDayTotals(draft).baseBs}/></div></details></> : null}
  </section>;
}
