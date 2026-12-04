import { useEffect, useRef } from 'react';
import { Clock3, LogIn, LogOut, X } from 'lucide-react';
import OwnerAvatar from './OwnerAvatar';
import { formatOwnerDayLabel as ownerDayLabel } from '../../utils/ownerTablet.js';
import { formatAttendanceSpan } from '../../utils/attendanceAnalysis.js';

export default function OwnerEmployeeDetail({ person, date, onClose }) {
  const dialog = useRef(null), close = useRef(null);
  useEffect(() => {
    const previous = document.activeElement, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; close.current?.focus();
    return () => { document.body.style.overflow = overflow; previous?.focus?.(); };
  }, []);
  return <div className="lia-detail-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="lia-detail" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="lia-person-title" onKeyDown={event => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') { const controls = [...dialog.current.querySelectorAll('button,a[href],input')]; const first=controls[0],last=controls.at(-1); if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();} }
    }}>
      <button type="button" className="lia-detail-x" ref={close} onClick={onClose} aria-label="Cerrar ficha"><X /></button>
      <div className="lia-detail-profile"><OwnerAvatar photoUrl={person.photoUrl} name={person.name} workerId={person.key} loading="eager" /><h2 id="lia-person-title">{person.name}</h2><p>{ownerDayLabel(date)}</p><p className="lia-detail-state">{person.issues?.length ? 'Revisar marcaciones' : person.marks.at(-1)?.type === 'entrada' ? 'Última marca: entrada' : person.marks.at(-1)?.type === 'salida' ? 'Última marca: salida' : 'Sin registros'}</p></div>
      <div className="lia-detail-hours"><Clock3 size={26} /><div><span>Horas trabajadas</span><strong>{person.workedMinutes == null ? 'Sin horas calculadas' : `${formatAttendanceSpan(person.workedMinutes)} h`}</strong></div></div>
      <p className="lia-detail-note">Jornadas iniciadas este día. Se utiliza el cálculo de asistencia existente, con su límite de 18 horas por intervalo.</p>
      {person.pending && <p className="lia-detail-warning">Hay una entrada pendiente de salida.</p>}
      {person.issues?.length > 0 && <div className="lia-detail-warning"><strong>Marcas para revisar</strong><ul>{[...new Set(person.issues)].map(issue=><li key={issue}>{issue}</li>)}</ul></div>}
      <h3>Marcas del día</h3><ol className="lia-mark-history">{person.marks.map((mark,index)=><li className={mark.type} key={mark.id || index}>{mark.type==='entrada'?<LogIn size={23}/>:<LogOut size={23}/>}<span>{mark.type==='entrada'?'Entrada':'Salida'}</span><time>{mark.time}</time></li>)}</ol>
      {!person.marks.length && <p className="lia-detail-note">Sin registros de asistencia en este día.</p>}
      <button type="button" className="lia-detail-close" onClick={onClose}>Cerrar</button>
    </section>
  </div>;
}
