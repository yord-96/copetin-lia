import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Fingerprint, RotateCw, Search } from 'lucide-react';
import { api } from '../../services/api';
import { getAttendanceDateKey, shiftAttendanceDateKey } from '../../utils/attendanceAnalysis.js';

import OwnerAvatar from './OwnerAvatar';
import OwnerDatePicker from './OwnerDatePicker';
import OwnerEmployeeDetail from './OwnerEmployeeDetail';
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function OwnerAttendanceGallery({ actorId, onBack }) {
  const [date, setDate] = useState(() => getAttendanceDateKey(new Date()));
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState(null);
  const [result, setResult] = useState({ data: null, loading: true, error: '' });
  const loading = result.loading && result.data?.date !== date;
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
  const pickDate = value => { if (value) { setDate(value); setSelected(null); } };
  const total = result.data?.people.length ?? 0;
  const marked = result.data?.people.filter(person=>person.marks.length).length ?? 0;
  return <section className="lia-attendance" aria-label="Asistencia por trabajador">
    <button type="button" className="lia-back" onClick={onBack}><ChevronLeft size={25} />Volver</button>
    <div className="lia-page-heading"><div className="lia-attendance-title"><Fingerprint size={54} strokeWidth={1.8} /><h1>Asistencia</h1></div><button type="button" className="lia-icon-button" onClick={() => setRefresh(value => value + 1)} disabled={result.loading} aria-label="Actualizar asistencia"><RotateCw size={23} /></button></div>
    <div className="lia-day-toolbar">
      <button type="button" className="lia-icon-button" aria-label="Día anterior" onClick={() => pickDate(shiftAttendanceDateKey(date, -1))}><ChevronLeft /></button>
      <OwnerDatePicker value={date} onChange={pickDate} />
      <button type="button" className="lia-icon-button" aria-label="Día siguiente" onClick={() => pickDate(shiftAttendanceDateKey(date, 1))}><ChevronRight /></button>
      <button type="button" className="lia-today" onClick={() => pickDate(getAttendanceDateKey(new Date()))}>Hoy</button>
    </div>
    <label className="lia-search"><Search size={25} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar trabajador" aria-label="Buscar trabajador" /></label>
    <div className="lia-day-counts" aria-label="Resumen del día">{[[total,'Trabajadores'],[marked,'Con registros'],[total-marked,'Sin registros']].map(([count,label])=><div key={label}><strong>{loading?'…':count}</strong><span>{label}</span></div>)}</div>
    {result.error && <div role="alert" className="lia-error"><p>{result.error}</p><button type="button" onClick={() => setRefresh(value => value + 1)}>Volver a intentar</button></div>}
    {loading ? <p role="status" className="lia-loading">Consultando entradas y salidas…</p> : <div className="lia-people-grid">{people.map(person => {
      const lastType = person.marks.at(-1)?.type;
      const issue = person.issues?.length > 0;
      return <article className={`lia-person ${issue?'issue':lastType || 'unmarked'}`} key={person.key}>
        <button type="button" className="lia-person-open" onClick={()=>setSelected(person)} aria-label={`Ver asistencia de ${person.name}`}><span className="lia-avatar"><OwnerAvatar photoUrl={person.photoUrl} name={person.name} /><i /></span><strong className="lia-person-name">{person.name}</strong><span className="lia-person-status">{issue?'Marcas para revisar':lastType === 'entrada' ? 'Última marca: entrada' : lastType === 'salida' ? 'Última marca: salida' : 'Sin registros este día'}</span></button>
        <div className="lia-person-times">{['entrada', 'salida'].map(type => <div key={type}><h3>{type === 'entrada' ? 'Entradas' : 'Salidas'}</h3>{person.marks.some(mark => mark.type === type) ? person.marks.filter(mark => mark.type === type).map((mark, index) => <time key={mark.id || index}>{mark.time}</time>) : <span className="lia-no-time">Sin registro</span>}</div>)}</div>
      </article>;
    })}</div>}
    {!loading && !result.error && !people.length && <p className="lia-loading">{query ? 'No hay trabajadores con ese nombre.' : 'No hay usuarios para mostrar.'}</p>}
    <p className="lia-timezone">Horas de Bolivia. Se utiliza un avatar ilustrado provisional donde no hay foto de perfil.</p>
    {selected && <OwnerEmployeeDetail person={selected} date={date} onClose={()=>setSelected(null)} />}
  </section>;
}
