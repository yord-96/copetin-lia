import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, RotateCw, Search } from 'lucide-react';
import { api } from '../../services/api';
import { getAttendanceDateKey, shiftAttendanceDateKey } from '../../utils/attendanceAnalysis.js';

const dayLabel = date => new Intl.DateTimeFormat('es-BO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/La_Paz' }).format(new Date(`${date}T12:00:00Z`));
const initials = name => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function OwnerAttendanceGallery({ actorId }) {
  const [date, setDate] = useState(() => getAttendanceDateKey(new Date()));
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState({ data: null, loading: true, error: '' });
  const loading = result.loading && result.data?.date !== date;
  const calendar = useRef(null);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Hide the previous day's marks while the new request is pending.
    setResult(current => ({ ...current, loading: true, error: '' }));
    api.attendance.ownerDay({ actorId, date, signal: controller.signal }).then(data => {
      if (active) setResult({ data, loading: false, error: '' });
    }).catch(error => {
      if (active && error.name !== 'AbortError') setResult({ data: null, loading: false, error: error.message || 'No se pudo cargar la asistencia.' });
    });
    return () => { active = false; controller.abort(); };
  }, [actorId, date, refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') setRefresh(value => value + 1); }, 60000);
    return () => window.clearInterval(timer);
  }, []);
  const people = useMemo(() => (result.data?.people ?? []).filter(person => normalize(person.name).includes(normalize(query.trim()))), [result.data, query]);
  const pickDate = value => { if (value) { setDate(value); if (calendar.current) calendar.current.open = false; } };
  return <section className="lia-attendance" aria-label="Asistencia por trabajador">
    <div className="lia-page-heading"><div><p className="lia-eyebrow">El equipo</p><h1>Asistencia</h1><p>Entradas y salidas de cada trabajador.</p></div><button type="button" className="lia-icon-button" onClick={() => setRefresh(value => value + 1)} disabled={result.loading} aria-label="Actualizar asistencia"><RotateCw size={21} /></button></div>
    <div className="lia-day-toolbar">
      <button type="button" className="lia-icon-button" aria-label="Día anterior" onClick={() => pickDate(shiftAttendanceDateKey(date, -1))}><ChevronLeft /></button>
      <details className="lia-calendar" ref={calendar}><summary><CalendarDays size={22} /><span>{dayLabel(date)}</span></summary><div className="lia-calendar-popover"><label>Elegir día<input aria-label="Elegir día de asistencia" type="date" value={date} onChange={event => pickDate(event.target.value)} /></label></div></details>
      <button type="button" className="lia-icon-button" aria-label="Día siguiente" onClick={() => pickDate(shiftAttendanceDateKey(date, 1))}><ChevronRight /></button>
      <button type="button" className="lia-today" onClick={() => pickDate(getAttendanceDateKey(new Date()))}>Hoy</button>
    </div>
    <div className="lia-attendance-overview"><p>{loading ? 'Cargando el día…' : result.data ? <><strong>{result.data.people.filter(person => person.marks.length).length}</strong> con marcas <span>de {result.data.people.length} personas</span></> : 'Asistencia del día'}</p><label className="lia-search"><Search size={19} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar trabajador" aria-label="Buscar trabajador" /></label></div>
    {result.error && <div role="alert" className="lia-error"><p>{result.error}</p><button type="button" onClick={() => setRefresh(value => value + 1)}>Volver a intentar</button></div>}
    {loading ? <p role="status" className="lia-loading">Consultando entradas y salidas…</p> : <div className="lia-people-grid">{people.map(person => {
      const lastType = person.marks.at(-1)?.type;
      return <article className={`lia-person ${lastType || 'unmarked'}`} key={person.key}>
        <div className="lia-avatar" aria-hidden="true">{initials(person.name)}<span /></div><h2>{person.name}</h2>
        <p className="lia-person-status">{lastType === 'entrada' ? 'Última marca: entrada' : lastType === 'salida' ? 'Última marca: salida' : 'Sin marcas este día'}</p>
        <div className="lia-person-times">{['entrada', 'salida'].map(type => <div key={type}><h3>{type === 'entrada' ? 'Entradas' : 'Salidas'}</h3>{person.marks.some(mark => mark.type === type) ? person.marks.filter(mark => mark.type === type).map((mark, index) => <time key={mark.id || index}>{mark.time}</time>) : <span className="lia-no-time">—</span>}</div>)}</div>
      </article>;
    })}</div>}
    {!loading && !result.error && !people.length && <p className="lia-loading">{query ? 'No hay trabajadores con ese nombre.' : 'No hay usuarios para mostrar.'}</p>}
    <p className="lia-timezone">Horas de Bolivia. Las marcas se muestran tal como fueron registradas.</p>
  </section>;
}
