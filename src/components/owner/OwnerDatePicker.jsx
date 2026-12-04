import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { getAttendanceDateKey } from '../../utils/attendanceAnalysis.js';
import { formatOwnerDayLabel as ownerDayLabel } from '../../utils/ownerTablet.js';

const monthLabel = value => new Intl.DateTimeFormat('es-BO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}-01T12:00:00Z`));
const pad = number => String(number).padStart(2, '0');

export default function OwnerDatePicker({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(value.slice(0, 7));
  const root = useRef(null), trigger = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = event => { if (!root.current?.contains(event.target)) setOpen(false); };
    const escape = event => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const [year, monthNumber] = month.split('-').map(Number);
  const first = (new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const today = getAttendanceDateKey(new Date());
  const move = delta => { const next = new Date(Date.UTC(year, monthNumber - 1 + delta, 1)); setMonth(`${next.getUTCFullYear()}-${pad(next.getUTCMonth()+1)}`); };
  return <div className="lia-calendar" ref={root}>
    <button type="button" ref={trigger} className="lia-date-trigger" aria-expanded={open} aria-controls="lia-month-calendar" onClick={() => { setMonth(value.slice(0, 7)); setOpen(current => !current); }}><CalendarDays size={24} /><span>{ownerDayLabel(value)}</span><ChevronDown size={20} /></button>
    {open && <div className="lia-calendar-panel" id="lia-month-calendar" role="group" aria-label="Elegir día de asistencia">
      <div className="lia-month-head"><button type="button" aria-label="Mes anterior" onClick={() => move(-1)}><ChevronLeft /></button><strong aria-live="polite">{monthLabel(month)}</strong><button type="button" aria-label="Mes siguiente" onClick={() => move(1)}><ChevronRight /></button></div>
      <div className="lia-calendar-jump"><label>Mes<select aria-label="Elegir mes" value={monthNumber} onChange={event=>setMonth(`${year}-${pad(event.target.value)}`)}>{Array.from({length:12},(_,index)=><option key={index} value={index+1}>{new Intl.DateTimeFormat('es-BO',{month:'long',timeZone:'UTC'}).format(new Date(Date.UTC(year,index,1)))}</option>)}</select></label><label>Año<select aria-label="Elegir año" value={year} onChange={event=>setMonth(`${event.target.value}-${pad(monthNumber)}`)}>{Array.from({length:301},(_,index)=><option key={index} value={1900+index}>{1900+index}</option>)}</select></label></div><div className="lia-month-grid">{['L','M','X','J','V','S','D'].map((day,index)=><span className="lia-weekday" key={index}>{day}</span>)}{Array.from({ length: first }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}{Array.from({ length: days }, (_, index) => {
        const date = `${month}-${pad(index+1)}`;
        return <button type="button" key={date} aria-label={ownerDayLabel(date)} aria-pressed={date === value} className={date === today ? 'is-today' : ''} onClick={() => { onChange(date); setOpen(false); trigger.current?.focus(); }}>{index+1}</button>;
      })}</div>
    </div>}
  </div>;
}
