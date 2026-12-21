import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { getAttendanceDateKey } from '../../utils/attendanceAnalysis.js';
export default function AttendanceSlipManager({ actorId, onBack, filters = {}, maxIntervalHours = 18 }) {
  const today = getAttendanceDateKey(new Date());
  const [dateFrom, setDateFrom] = useState(filters.dateFrom || today.slice(0,7) + '-01');
  const [dateTo, setDateTo] = useState(filters.dateTo || today);
  const [rows, setRows] = useState([]), [query, setQuery] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(true), [revision, setRevision] = useState(0), [preview, setPreview] = useState(null);
  const reportRequest = useRef(null);
  useEffect(() => { let active = true; setBusy(true); api.attendance.listSlips(actorId).then(data => { if (active) setRows(data); }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setBusy(false); }); return () => { active = false; }; }, [actorId, revision]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  useEffect(() => () => reportRequest.current?.abort(), []);
  const open = async row => { setBusy(true); setError(''); try { const blob = await api.attendance.slipFile(actorId, row.id); setPreview({ url: URL.createObjectURL(blob), reference: row.reference, title: 'Boleta guardada' }); } catch (e) { setError(e.message); } finally { setBusy(false); } };
  const remove = async row => { if (!window.confirm('¿Eliminar la boleta ' + row.reference + ' de ' + row.personName + '?')) return; setBusy(true); setError(''); try { await api.attendance.slipFile(actorId, row.id, true); setPreview(null); setRevision(value => value + 1); } catch (e) { setError(e.message); setBusy(false); } };
  const printHours = async () => {
    if (busy) return;
    if (!dateFrom || !dateTo || dateFrom > dateTo) { setError('Selecciona un período válido.'); return; }
    setBusy(true); setError(''); reportRequest.current = new AbortController();
    try {
      const blob = await api.attendance.workedHoursReport({ actorId, dateFrom, dateTo, maxIntervalHours, signal: reportRequest.current.signal });
      setPreview({ url: URL.createObjectURL(blob), reference: 'Registro-horas-' + dateFrom + '_' + dateTo, title: 'Registro de horas trabajadas' });
    } catch (e) { if (e.name !== 'AbortError') setError(e.message || 'No se pudo generar el registro.'); }
    finally { setBusy(false); }
  };
  const printAllSlips = async () => {
    if (busy) return;
    if (!dateFrom || !dateTo || dateFrom > dateTo) { setError('Selecciona un período válido.'); return; }
    setBusy(true); setError(''); reportRequest.current = new AbortController();
    try {
      const blob = await api.attendance.printSlips({ actorId, dateFrom, dateTo, maxIntervalHours, signal: reportRequest.current.signal });
      setRevision(value => value + 1);
      setPreview({ url: URL.createObjectURL(blob), reference: 'Boletas-' + dateFrom + '_' + dateTo, title: 'Boletas de pago - 2 por hoja carta' });
    } catch (e) { if (e.name !== 'AbortError') setError(e.message || 'No se pudieron preparar las boletas.'); }
    finally { setBusy(false); }
  };
  return <div>
    <div className="attendance-hours-actions"><button type="button" onClick={onBack}>Volver a horas</button><h3>Administrar boletas</h3><button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)}>Actualizar</button></div>
    <section className="worked-hours-register-panel" aria-label="Registro de horas trabajadas">
      <h4>Registro de horas trabajadas</h4>
      <p>Incluye a todos los trabajadores. Los campos sin datos quedan en blanco para completarlos a mano.</p>
      <div className="attendance-hours-actions"><label>Desde<input type="date" value={dateFrom} disabled={busy} onChange={e => setDateFrom(e.target.value)} /></label><label>Hasta<input type="date" value={dateTo} disabled={busy} onChange={e => setDateTo(e.target.value)} /></label><button type="button" className="primary-button" disabled={busy} onClick={printHours}>Imprimir registro de horas trabajadas</button></div>
    </section>
    <section className="worked-hours-register-panel" aria-label="Imprimir boletas guardadas">
      <div className="attendance-hours-actions"><strong>Boletas de pago del período</strong><button type="button" className="primary-button" disabled={busy} onClick={printAllSlips}>Generar e imprimir todas las boletas (2 por hoja carta)</button></div>
      <p>Genera las boletas faltantes de todos los trabajadores del rango indicado y las guarda. Imprime una por trabajador, en orden alfabético y dos por hoja carta. Los importes sin datos quedan en blanco.</p>
    </section>
    <label>Buscar boleta<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Persona, referencia o período" /></label>
    {error && <p role="alert">{error}</p>}{busy && <p role="status">Preparando documento…</p>}
    <div className="attendance-hours-table"><table><thead><tr><th>Boleta</th><th>Persona</th><th>Período</th><th>Emisión</th><th>Acciones</th></tr></thead><tbody>{rows.filter(row => [row.slipNumber, row.reference, row.personName, row.dateFrom, row.dateTo].join(' ').toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(row => <tr key={row.id}><td>{row.slipNumber && <strong>N° {row.slipNumber} · </strong>}{row.reference}</td><td>{row.personName}</td><td>{row.dateFrom} — {row.dateTo}</td><td>{row.date}</td><td><button disabled={busy} type="button" onClick={() => open(row)}>Ver / descargar</button><button disabled={busy} type="button" onClick={() => remove(row)}>Eliminar</button></td></tr>)}</tbody></table></div>
    {!busy && !rows.length && <p>Aún no hay boletas guardadas.</p>}
    {preview && <><div className="attendance-hours-actions"><strong>{preview.title}</strong><a href={preview.url} target="_blank" rel="noopener noreferrer">Abrir / imprimir</a><a href={preview.url} download={preview.reference + '.pdf'}>Descargar</a></div><iframe className="attendance-payment-preview" title={preview.title} src={preview.url} /></>}
  </div>;
}
