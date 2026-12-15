import { useRef, useState } from 'react';
import { Check, ChevronDown, Plus, CalendarDays, ChevronLeft, ChevronRight, Clock3, MapPin, PartyPopper, Truck } from 'lucide-react';
import './order-event.css';

const iso = date => date.toISOString().slice(0, 10);
const day = value => new Date(value + 'T12:00:00Z');
const human = (value, options) => day(value).toLocaleDateString('es-BO', { ...options, timeZone: 'UTC' });
const short = value => value ? human(value, { day: 'numeric', month: 'short' }) : 'Sin fecha';

export default function OrderEventStep({ draft, addresses, onAddress, onEditAddress, onField, onDate }) {
  const { eventDate, pickupDate, eventTime, eventType } = draft;
  const coordinate = draft.pickupDateMode === 'coordinate';
  const [target, setTarget] = useState('event');
  const pickup = target === 'pickup' && !coordinate;
  const selected = pickup ? pickupDate : eventDate;
  const [month, setMonth] = useState('');
  const first = (month || selected || eventDate || iso(new Date())).slice(0, 7) + '-01';
  const start = day(first);
  const shiftMonth = offset => {
    const date = day(first);
    date.setUTCMonth(date.getUTCMonth() + offset);
    setMonth(iso(date));
  };
  const focus = key => { setTarget(key); setMonth(''); };
  const choose = value => {
    if (pickup) onField('pickupDate', value);
    else onDate(value);
    setMonth('');
  };
  const shortcut = offset => {
    const date = day(eventDate);
    date.setUTCDate(date.getUTCDate() + offset);
    focus('pickup');
    onField('pickupDate', iso(date));
  };
  const days = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth()+1, 0)).getUTCDate();
  const address = addresses.find(entry => entry.id === draft.addressSource);
  return <>
    <div className="event-card event-fields">
      <h4><CalendarDays /> Datos del evento</h4>
      <label>Tipo de evento *
        <span><PartyPopper /><input value={eventType} onChange={e => onField('eventType', e.target.value)} placeholder="Social, corporativo, boda…" /></span>
      </label>
      <div className="event-pair">
        <label>Fecha del evento *
          <span><CalendarDays /><input type="date" value={eventDate} onFocus={() => focus('event')} onChange={e => { focus('event'); onDate(e.target.value); }} /></span>
        </label>
        <label>Hora del evento *
          <span><Clock3 /><input type="time" value={eventTime} onChange={e => onField('eventTime', e.target.value)} /></span>
        </label>
      </div>
      <div className="event-pair">
        <label>Fecha de recojo
          <span><Truck /><input type="date" aria-label="Fecha de recojo para disponibilidad" min={eventDate || undefined}
            value={coordinate ? eventDate : pickupDate} disabled={coordinate} onFocus={() => focus('pickup')}
            onChange={e => { focus('pickup'); onField('pickupDate', e.target.value); }} /></span>
        </label>
        {!coordinate && <div className="event-actions">
          <button type="button" disabled={!eventDate} onClick={() => shortcut(0)}>Mismo día</button>
          <button type="button" disabled={!eventDate} onClick={() => shortcut(1)}>Día siguiente</button>
        </div>}
      </div>
      <small>{coordinate ? 'Recojo por coordinar. Se consulta el día del evento.' : 'La consulta de disponibilidad incluye el día del recojo.'}</small>
      <h4><MapPin /> Lugar del evento <small className="event-client">{draft.customerName}</small></h4>
      {addresses.length > 0 && <AddressPicker addresses={addresses} selected={address} onAddress={onAddress} />}
      <label className="location">Dirección del evento *
        <span><MapPin /><input value={draft.address} onChange={e => onEditAddress(e.target.value)} placeholder="Calle, número y referencia" /></span>
      </label>
    </div>
    <div className="event-card event-calendar">
      <h4><CalendarDays /> Calendario</h4>
      <div className="event-actions" role="group" aria-label="Fecha a elegir">
        <button type="button" aria-pressed={!pickup} onClick={() => focus('event')}>Evento · {short(eventDate)}</button>
        <button type="button" aria-pressed={pickup} disabled={coordinate} onClick={() => focus('pickup')}>Recojo · {coordinate ? 'Por coordinar' : short(pickupDate)}</button>
      </div>
      <div className="event-month">
        <button type="button" aria-label="Mes anterior" onClick={() => shiftMonth(-1)}><ChevronLeft /></button>
        <strong aria-live="polite">{human(first, {month:'long', year:'numeric'})}</strong>
        <button type="button" aria-label="Mes siguiente" onClick={() => shiftMonth(1)}><ChevronRight /></button>
      </div>
      <div className="event-days">
        {['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'].map(name => <small key={name}>{name}</small>)}
        {Array.from({length:days}, (_,index) => {
          const value = first.slice(0,8) + String(index+1).padStart(2,'0');
          return <button type="button" key={value} style={!index ? {gridColumnStart:(start.getUTCDay()+6)%7+1} : undefined}
            disabled={pickup && value < eventDate} aria-label={human(value, {dateStyle:'full'})} aria-pressed={value === selected}
            className={value === eventDate ? 'event-start' : !coordinate && value === pickupDate ? 'event-end' :
              !coordinate && value > eventDate && value < pickupDate ? 'event-middle' : ''}
            onClick={() => choose(value)}>{index+1}</button>;
        })}
      </div>
      <small>Selecciona un día para cambiar {pickup ? 'el recojo' : 'el evento'}.</small>
    </div>
  </>;
}

function AddressPicker({ addresses, selected, onAddress }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const menu = useRef(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const show = () => {
    setOpen(true);
    requestAnimationFrame(() => {
      const list = menu.current;
      if (!list) return;
      const row = list.querySelector('[aria-pressed=true]') || list.firstElementChild;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    });
  };
  const handleKey = event => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      event.preventDefault();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (!open) return show();
    const rows = Array.from(menu.current.children);
    const next = rows.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    rows[(next + rows.length) % rows.length].focus();
  };
  const choose = id => {
    if (id !== selected?.id) onAddress(id);
    close();
    if (id === 'manual') trigger.current?.closest('.event-fields')?.querySelector('.location input')?.focus();
  };
  const label = entry => entry.label.replace(/^Direccion\b/i, 'Dirección');
  return <div className="address-picker" onKeyDown={handleKey}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <span id="address-caption">Direcciones guardadas</span>
    <button type="button" ref={trigger} aria-expanded={open} aria-labelledby="address-caption address-choice"
      className="address-trigger" onClick={() => open ? close() : show()}>
      <MapPin /><span id="address-choice">{selected ? label(selected) : 'Otra dirección'}</span><ChevronDown />
    </button>
    {open && <div className="address-menu" role="group" aria-label="Elegir dirección">
      <div ref={menu} className="address-options">
        {addresses.map(entry => <button type="button" key={entry.id} aria-pressed={entry === selected}
          onClick={() => choose(entry.id)}>
          <MapPin /><span><strong>{entry.address || entry.city}</strong>
            <small>{[label(entry), entry.address && entry.city].filter(Boolean).join(' · ')}</small></span>
          {entry === selected && <Check />}
        </button>)}
        <button type="button" className="address-new" onClick={() => choose('manual')}><Plus />Otra dirección</button>
      </div>
    </div>}
  </div>;
}
