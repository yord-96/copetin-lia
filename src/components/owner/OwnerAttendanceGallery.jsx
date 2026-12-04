import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Fingerprint, RotateCw, Search, X, Users, CheckCircle2, Clock3, LogIn, LogOut } from 'lucide-react';
import { api } from '../../services/api';
import { getAttendanceDateKey, shiftAttendanceDateKey } from '../../utils/attendanceAnalysis.js';

import OwnerAvatar from './OwnerAvatar';
import OwnerDatePicker from './OwnerDatePicker';
import OwnerEmployeeDetail from './OwnerEmployeeDetail';
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function OwnerAttendanceGallery({ actorId, onBack }) {
  const [date, setDate] = useState(() => getAttendanceDateKey(new Date()));
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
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
  const people = useMemo(() => (result.data?.people ?? []).filter(person => normalize(query.trim()).split(/\s+/).every(word=>normalize(person.name).includes(word)) && (filter==='all' || (filter==='marked' ? person.marks.length>0 : person.marks.length===0))), [result.data, query, filter]);
  const pickDate = value => { if (value) { setDate(value); setSelected(null); } };
  const total = result.data?.people.length ?? 0;
  const marked = result.data?.people.filter(person=>person.marks.length).length ?? 0;
  return <section className="lia-attendance" aria-label="Asistencia por trabajador">
    <div className="lia-page-heading"><button type="button" className="lia-back" onClick={onBack}><ChevronLeft size={25} />Volver</button>
    <div className="lia-attendance-title"><Fingerprint size={54} strokeWidth={1.8} /><h1>Asistencia</h1></div><button type="button" className="lia-icon-button lia-refresh" onClick={() => setRefresh(value => value + 1)} disabled={result.loading} aria-label="Actualizar asistencia"><RotateCw size={23} /><span>Actualizar</span></button></div>
    <div className="lia-day-toolbar">
      <button type="button" className="lia-icon-button" aria-label="Día anterior" onClick={() => pickDate(shiftAttendanceDateKey(date, -1))}><ChevronLeft /></button>
      <OwnerDatePicker value={date} onChange={pickDate} />
      <button type="button" className="lia-icon-button" aria-label="Día siguiente" onClick={() => pickDate(shiftAttendanceDateKey(date, 1))}><ChevronRight /></button>
      <button type="button" className="lia-today" onClick={() => pickDate(getAttendanceDateKey(new Date()))}>Hoy</button>
    </div>
    <label className="lia-search"><Search size={25} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar trabajador" aria-label="Buscar trabajador" />{query && <button type="button" aria-label="Limpiar búsqueda" onClick={()=>setQuery('')}><X size={24}/></button>}</label>
    <div className="lia-day-counts" aria-label="Resumen del día">{[[total,'Todos','all',<Users size={25}/>],[marked,'Con registros','marked',<CheckCircle2 size={25}/>],[total-marked,'Sin registros','unmarked',<Clock3 size={25}/>]].map(([count,label,key,icon])=><button type="button" key={key} className={`lia-filter-${key}`} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{icon}<strong>{loading?'…':count}</strong><span>{label}</span></button>)}</div>
    {result.error && <div role="alert" className="lia-error"><p>{result.error}</p><button type="button" onClick={() => setRefresh(value => value + 1)}>Volver a intentar</button></div>}
    {loading ? <p role="status" className="lia-loading">Consultando entradas y salidas…</p> : <div className="lia-people-grid">{people.map(person => {
      const lastType = person.marks.at(-1)?.type;
      const issue = person.issues?.length > 0;
      return <article onClick={()=>setSelected(person)} className={`lia-person ${issue?'issue':lastType || 'unmarked'}`} key={person.key}>
        <button type="button" className="lia-person-open" onClick={()=>setSelected(person)} aria-label={`Ver asistencia de ${person.name}`}><span className="lia-avatar"><OwnerAvatar photoUrl={person.photoUrl} name={person.name} workerId={person.key} /><i /></span><strong className="lia-person-name">{person.name.toLocaleLowerCase('es-BO')}</strong><span className="lia-person-status">{issue?'Revisar marcaciones':lastType === 'entrada' ? 'Última marca: entrada' : lastType === 'salida' ? 'Última marca: salida' : 'Sin registros'}</span></button>
        <div className="lia-person-times">{['entrada', 'salida'].map(type => { const marks=person.marks.filter(mark=>mark.type===type); return <div key={type} className={`${type} ${marks.length?'':'empty'}`}><h3>{type==='entrada'?<LogIn size={18}/>:<LogOut size={18}/>} {type === 'entrada' ? 'Entradas' : 'Salidas'}</h3>{marks.length ? marks.slice(0,3).map((mark, index) => <time key={mark.id || index}>{mark.time}</time>) : <span className="lia-no-time"><b>—</b>Sin registro</span>}</div>; })}</div>
        {person.marks.filter(mark=>mark.type==='entrada').length>3 || person.marks.filter(mark=>mark.type==='salida').length>3 ? <button type="button" className="lia-see-all" onClick={()=>setSelected(person)}>Ver todas (+{Math.max(0,person.marks.filter(mark=>mark.type==='entrada').length-3)+Math.max(0,person.marks.filter(mark=>mark.type==='salida').length-3)})</button>:null}
      </article>;
    })}</div>}
    {!loading && !result.error && !people.length && <p className="lia-loading">{query ? 'No hay trabajadores con ese nombre.' : 'No hay usuarios para mostrar.'}</p>}
    <p className="lia-timezone">Horas de Bolivia. Las iniciales identifican a quienes no tienen foto de perfil. Sin registros no significa ausencia.</p>
    {selected && <OwnerEmployeeDetail person={selected} date={date} onClose={()=>setSelected(null)} />}
  </section>;
}
