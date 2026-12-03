import { canManageAttendance } from '../../utils/attendanceManagement';
import { attendanceDateTimeInput, attendanceInputToIso, attendanceTimeTyping, formatAttendanceDateTime } from '../../utils/attendanceDateTime.js';
import { formatAttendanceTime } from '../../utils/attendanceAnalysis.js';
import { attendanceNeedsPhoto, getAttendanceWorkReason } from '../../utils/attendancePolicy';
import { createAttendanceSubmissionTracker } from '../../utils/attendanceSubmission';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../services/api';
import { compressAttendanceImage } from '../../utils/attendancePhotos';
import { getUserDisplayRole } from '../../utils/permissions';
import { DEFAULT_MAX_INTERVAL_HOURS, getAttendanceDateKey, shiftAttendanceDateKey, loadAttendanceReportRecords, filterAttendanceReportRecords, attendanceRecordMatchesQuery } from '../../utils/attendanceAnalysis';
import { createAttendanceWorkbook } from '../../utils/attendanceWorkbook';
const AttendanceHoursModal = lazy(() => import('./AttendanceHoursModal'));

const getInputDate = (date = new Date()) => getAttendanceDateKey(date);

const normalizeText = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase();


const getAttendancePhotoSource = (record) =>
  String(record?.photoUrl || record?.photoDataUrl || '').trim();

function AttendancePhoto({ src, alt, className = '' }) {
  const [failedSrc, setFailedSrc] = useState('');
  const failed = failedSrc === src;
  if (!src || failed) {
    return <span className="attendance-photo-placeholder">Foto no disponible</span>;
  }
  return <img className={className} src={src} alt={alt} onError={() => setFailedSrc(src)} />;
}

const buildReadableAddress = (payload, latitude, longitude) => {
  const address = payload?.address ?? {};
  const parts = [
    address.road,
    address.pedestrian,
    address.neighbourhood || address.suburb,
    address.city || address.town || address.village,
  ]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean);
  const uniqueParts = [...new Set(parts)];
  if (uniqueParts.length > 0) {
    return uniqueParts.join(', ');
  }
  return String(payload?.display_name ?? '').trim() || `${latitude}, ${longitude}`;
};

const resolveStreetAddress = async (latitude, longitude) => {
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(latitude));
  url.searchParams.set('lon', String(longitude));
  url.searchParams.set('zoom', '18');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('accept-language', 'es');

  const response = await fetch(url.toString(), {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error('No se pudo convertir la ubicación GPS a calles.');
  }
  return buildReadableAddress(await response.json(), latitude, longitude);
};

function AttendanceSection({
  records = [],
  users = [],
  usersLoading = false,
  currentUser = null,
  canMark = true,
  onLoadRecords,
  onCreateRecord,
}) {
  const canManage = canManageAttendance(currentUser);
  const [managementDraft, setManagementDraft] = useState(null);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [managementBusy, setManagementBusy] = useState(false);
  const [managementError, setManagementError] = useState('');
  const [managedRecords, setManagedRecords] = useState({});
  records = records.map(record => managedRecords[record.id] ?? record).filter(record => !record.deletedAt);
  records = [...Object.values(managedRecords).filter(record => !record.deletedAt && !records.some(row => row.id === record.id)), ...records];
  const openManager = record => {
    if (!canManage) return;
    setHoursOpen(false);
    const localDate = attendanceDateTimeInput(record?.capturedAt ?? Date.now());
    setManagementError('');
    setManagementDraft({ id: record?.id ?? '', userId: record?.userId || currentUser.id, capturedAt: localDate, originalCapturedAt: record?.capturedAt ?? null, type: record?.type || 'entrada', location: record?.location || '', reason: record?.reason || '' });
  };
  const saveManagedAttendance = async event => {
    event.preventDefault(); if (!canManage || managementBusy) return;
    setManagementBusy(true); setManagementError('');
    try {
      const record = await api.attendance.manageRecord({ actorId: currentUser.id, action: managementDraft.id ? 'edit' : 'create', id: managementDraft.id, record: { userId: managementDraft.userId, type: managementDraft.type, location: managementDraft.location, reason: managementDraft.reason, capturedAt: managementDraft.originalCapturedAt && attendanceDateTimeInput(managementDraft.originalCapturedAt) === managementDraft.capturedAt ? managementDraft.originalCapturedAt : attendanceInputToIso(managementDraft.capturedAt) } });
      setManagedRecords(current => ({ ...current, [record.id]: record }));
      setManagementDraft(null); setStatus('Asistencia guardada.');
      if (onLoadRecords) { await onLoadRecords(filters); setManagedRecords({}); }
    } catch (error) { setManagementError(error.message); } finally { setManagementBusy(false); }
  };
  const deleteManagedAttendance = async record => {
    if (!canManage || managementBusy || !window.confirm('Eliminar la asistencia ' + record.code + ' de ' + record.userName + '?')) return;
    setManagementBusy(true);
    try {
      await api.attendance.manageRecord({ actorId: currentUser.id, action: 'delete', id: record.id });
      setManagedRecords(current => ({ ...current, [record.id]: { ...record, deletedAt: new Date().toISOString() } }));
      setStatus('Asistencia eliminada.');
      if (onLoadRecords) { await onLoadRecords(filters); setManagedRecords({}); }
    } catch (error) { setError(error.message); } finally { setManagementBusy(false); }
  };
  const [form, setForm] = useState({
    type: 'entrada',
    location: '',
    reason: 'Ingreso trabajo',
    latitude: null,
    longitude: null,
  });
  const [photoDraft, setPhotoDraft] = useState(null);
  const [markingMode, setMarkingMode] = useState('personal');
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [manualParticipantNames, setManualParticipantNames] = useState([]);
  const [manualParticipantDraft, setManualParticipantDraft] = useState('');
  const [participantQuery, setParticipantQuery] = useState('');
  const [filters, setFilters] = useState({
    dateFrom: getInputDate(),
    dateTo: getInputDate(),
    type: 'all',
    query: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitInFlight = useRef(false);
  const submissionTracker = useRef(null);
  if (!submissionTracker.current) submissionTracker.current = createAttendanceSubmissionTracker();
  const [isLocating, setIsLocating] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [photoPreview, setPhotoPreview] = useState(null);
  const [isReportLoading, setIsReportLoading] = useState(false);
  const [isExportingAttendance, setIsExportingAttendance] = useState(false);
  const [isPrintingBasic, setIsPrintingBasic] = useState(false);
  const [basicReportPreview, setBasicReportPreview] = useState(null);
  const basicReportRequest = useRef(null);
  const [maxIntervalHours, setMaxIntervalHours] = useState(DEFAULT_MAX_INTERVAL_HOURS);

  useEffect(() => () => { basicReportRequest.current?.abort(); }, []);
  useEffect(() => () => { if (basicReportPreview) URL.revokeObjectURL(basicReportPreview.url); }, [basicReportPreview]);

  const printBasicAttendance = async () => {
    if (!canManage || isPrintingBasic) return;
    if (!filters.dateFrom || !filters.dateTo || filters.dateFrom > filters.dateTo) { setError('Selecciona un día o un rango de fechas válido.'); return; }
    setError(''); setIsPrintingBasic(true);
    const controller = new AbortController(); basicReportRequest.current = controller;
    try {
      const blob = await api.attendance.basicReport({ actorId: currentUser.id, ...filters, signal: controller.signal });
      if (!controller.signal.aborted) setBasicReportPreview({ url: URL.createObjectURL(blob), fileName: `Asistencia-basica-${filters.dateFrom}_${filters.dateTo}.pdf` });
    } catch (error) { if (error.name !== 'AbortError') setError(error.message || 'No se pudo generar el reporte básico.'); }
    finally { if (!controller.signal.aborted) setIsPrintingBasic(false); }
  };

  useEffect(() => () => {
    if (photoDraft?.previewUrl) {
      URL.revokeObjectURL(photoDraft.previewUrl);
    }
  }, [photoDraft?.previewUrl]);

  useEffect(() => {
    if (!onLoadRecords) return undefined;
    let disposed = false;
    const timerId = window.setTimeout(async () => {
      setIsReportLoading(true);
      try {
        await onLoadRecords({
          actorId: currentUser?.id,
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
          type: filters.type,
          query: filters.query,
          limit: 300,
        });
      } catch (loadError) {
        if (!disposed) setError(loadError.message || 'No se pudo cargar el reporte de asistencia.');
      } finally {
        if (!disposed) setIsReportLoading(false);
      }
    }, filters.query ? 250 : 0);
    return () => {
      disposed = true;
      window.clearTimeout(timerId);
    };
  }, [filters.dateFrom, filters.dateTo, filters.type, filters.query, onLoadRecords]);

  const currentTimeLabel = formatAttendanceTime(Date.now()).slice(0, 5);
  const todayLabel = new Date().toLocaleDateString('es-BO', { timeZone: 'America/La_Paz',
    weekday: 'long',
    day: '2-digit',
    month: 'long',
  });

  const todayRecords = useMemo(
    () => records.filter((record) => getInputDate(new Date(record.capturedAt ?? record.createdAt)) === getInputDate()),
    [records],
  );

  const filteredRecords = useMemo(() => {
    return records.filter((record) => {
      const dateKey = getInputDate(new Date(record.capturedAt ?? record.createdAt));
      if (filters.dateFrom && dateKey < filters.dateFrom) return false;
      if (filters.dateTo && dateKey > filters.dateTo) return false;
      if (filters.type !== 'all' && record.type !== filters.type) return false;
      return attendanceRecordMatchesQuery(record, filters.query);
    });
  }, [filters, records]);


  const exportAttendanceExcel = async () => {
    if (!canManage || isExportingAttendance) return;
    setError('');
    setStatus('');
    setIsExportingAttendance(true);
    try {
      if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) throw new Error('La fecha inicial no puede ser posterior a la final.');
      const [exportSource, calculationSource] = await Promise.all([
        loadAttendanceReportRecords(api.attendance.listRecords, { ...filters, actorId: currentUser?.id }),
        loadAttendanceReportRecords(api.attendance.listRecords, {
          actorId: currentUser?.id,
          dateFrom: filters.dateFrom ? shiftAttendanceDateKey(filters.dateFrom, -2) : '',
          dateTo: filters.dateTo ? shiftAttendanceDateKey(filters.dateTo, 2) : '',
          type: 'all', query: '',
        }),
      ]);
      const sortedRecords = filterAttendanceReportRecords(exportSource, filters);
      const workbook = await createAttendanceWorkbook({ records: sortedRecords, calculationRecords: calculationSource, filters, maxIntervalHours });
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `asistencia-${filters.dateFrom || 'inicio'}_${filters.dateTo || 'fin'}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Excel generado con ${sortedRecords.length} marcas, jornadas calculadas, entradas en curso e incidencias.`);
    } catch (exportError) {
      setError(exportError?.message || 'No se pudo generar el reporte Excel de asistencia.');
    } finally {
      setIsExportingAttendance(false);
    }
  };

  const selectableUsers = useMemo(
    () => users
      .filter((user) => !user?.deletedAt && String(user?.status ?? 'active') === 'active')
      .slice()
      .sort((a, b) => String(a?.fullName ?? a?.username ?? '').localeCompare(String(b?.fullName ?? b?.username ?? ''), 'es')),
    [users],
  );

  const filteredSelectableUsers = useMemo(() => {
    const query = normalizeText(participantQuery).trim();
    if (!query) return selectableUsers;
    return selectableUsers.filter((user) => normalizeText([
      user?.fullName,
      user?.username,
      user?.role,
    ].filter(Boolean).join(' ')).includes(query));
  }, [participantQuery, selectableUsers]);

  const selectedParticipants = useMemo(() => {
    const registered = selectedUserIds
      .map((userId) => selectableUsers.find((user) => String(user.id) === String(userId)))
      .filter(Boolean)
      .map((user) => ({
        userId: String(user.id),
        userName: String(user.fullName || user.username || 'Usuario').trim(),
        role: String(getUserDisplayRole(user) || 'Usuario').trim(),
        manual: false,
      }));
    const manual = manualParticipantNames.map((name) => ({
      userId: '',
      userName: name,
      role: 'Nombre manual',
      manual: true,
    }));
    return [...registered, ...manual];
  }, [manualParticipantNames, selectableUsers, selectedUserIds]);

  const toggleParticipantUser = (userId) => {
    setSelectedUserIds((current) => (
      current.includes(userId)
        ? current.filter((id) => id !== userId)
        : [...current, userId]
    ));
  };

  const addManualParticipant = () => {
    const name = String(manualParticipantDraft ?? '').trim().replace(/\s+/g, ' ');
    if (!name) return;
    const normalizedName = normalizeText(name);
    const alreadyRegistered = selectedParticipants.some((participant) => normalizeText(participant.userName) === normalizedName);
    if (alreadyRegistered) {
      setError('Esa persona ya esta incluida en la marcacion grupal.');
      return;
    }
    setManualParticipantNames((current) => [...current, name]);
    setManualParticipantDraft('');
    setError('');
  };

  const handlePhotoChange = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setError('');
    try {
      const processed = await compressAttendanceImage(file);
      setPhotoDraft((current) => {
        if (current?.previewUrl) URL.revokeObjectURL(current.previewUrl);
        return processed;
      });
      console.info('[copetin-attendance] Foto comprimida para asistencia.', {
        originalBytes: processed.originalSizeBytes,
        finalBytes: processed.sizeBytes,
        durationMs: processed.durationMs,
      });
    } catch (photoError) {
      setError(photoError.message || 'No se pudo cargar la foto.');
    } finally {
      // Permite volver a seleccionar/tomar la misma foto en Android/iPhone.
      input.value = '';
    }
  };


  const handleUseLocation = () => {
    setError('');
    setStatus('');
    if (!navigator.geolocation) {
      setError('Este dispositivo no permite capturar ubicación automática.');
      return;
    }
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const latitude = Number(position.coords.latitude.toFixed(6));
        const longitude = Number(position.coords.longitude.toFixed(6));
        const fallbackLocation = `${latitude}, ${longitude}`;
        let locationText = fallbackLocation;
        try {
          locationText = await resolveStreetAddress(latitude, longitude);
          setStatus('Ubicación capturada con calles. Puedes ajustarla manualmente si hace falta.');
        } catch {
          setStatus('GPS capturado como coordenadas. Si quieres, escribe manualmente la calle o referencia.');
        }
        setForm((current) => ({
          ...current,
          latitude,
          longitude,
          location: current.location || locationText,
        }));
        setIsLocating(false);
      },
      () => {
        setIsLocating(false);
        setError('No se pudo capturar la ubicación. Puedes escribirla manualmente.');
      },
      { enableHighAccuracy: true, timeout: 12000 },
    );
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitInFlight.current) return;
    if (!canMark) {
      setError('Tu usuario no tiene habilitada la marcación de asistencia.');
      return;
    }
    setError('');
    setStatus('');
    if (!photoDraft?.blob && attendanceNeedsPhoto(form.location)) {
      setError('Debes tomar una foto para registrar asistencia fuera de la empresa (Batallón Colorados o Jesús Aguayo).');
      return;
    }
    const participants = markingMode === 'responsable'
      ? selectedParticipants
      : [{
        userId: String(currentUser?.id ?? ''),
        userName: String(currentUser?.fullName || currentUser?.username || 'Usuario'),
        role: String(currentUser?.role || 'Usuario'),
        manual: false,
      }];
    if (markingMode === 'responsable' && participants.length === 0) {
      setError('Selecciona al menos un usuario o escribe el nombre de una persona.');
      return;
    }
    const submission = submissionTracker.current.get(JSON.stringify([currentUser?.id, form, markingMode, participants, photoDraft?.previewUrl]), participants.length, markingMode === 'responsable');
    submitInFlight.current = true;
    setIsSubmitting(true);
    try {
      const attendanceGroupId = submission.groupId;
      const uploadStartedAt = performance.now();
      const uploadedPhoto = submission.photo ?? (photoDraft?.blob ? await api.uploads.attendancePhoto(photoDraft.blob, {
        recordId: attendanceGroupId || `${currentUser?.id ?? 'attendance'}-${Date.now()}`,
      }) : {});
      submission.photo = uploadedPhoto;
      if (photoDraft?.blob) console.info('[copetin-attendance] Foto de asistencia subida.', {
        originalBytes: photoDraft?.originalSizeBytes,
        finalBytes: uploadedPhoto.bytes ?? photoDraft?.sizeBytes,
        durationMs: Math.round(performance.now() - uploadStartedAt),
      });
      const results = await Promise.allSettled(participants.map((participant, participantIndex) =>
        onCreateRecord?.({
          ...form,
          clientOperationId: submission.operations[participantIndex],
          reason: getAttendanceWorkReason(form.type),
          markingMode,
          attendanceGroupId,
          attendanceGroupSize: participants.length,
          responsibleUserId: markingMode === 'responsable' ? String(currentUser?.id ?? '') : '',
          responsibleName: markingMode === 'responsable'
            ? String(currentUser?.fullName || currentUser?.username || 'Responsable')
            : '',
          groupMemberNames: participants.map((entry) => entry.userName),
          userId: participant.userId,
          userName: participant.userName,
          role: participant.role,
          isManualParticipant: participant.manual,
          photoUrl: uploadedPhoto.photoUrl || '',
          photoMimeType: uploadedPhoto.mimeType ?? photoDraft?.mimeType ?? '',
          photoSizeBytes: uploadedPhoto.bytes ?? photoDraft?.sizeBytes ?? 0,
          photoWidth: photoDraft?.width ?? null,
          photoHeight: photoDraft?.height ?? null,
        }),
      ));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) {
        const confirmed = results.filter(result => result.status === 'fulfilled').length;
        throw new Error((confirmed ? confirmed + ' marca(s) confirmada(s). ' : '')
          + (failed.reason?.message || 'No se pudo confirmar la asistencia.')
          + ' Reintenta sin cambiar los datos: las marcas confirmadas no se duplicaran.');
      }
      submissionTracker.current.clear();
      setForm({
        type: 'entrada',
        location: '',
        reason: 'Ingreso trabajo',
        latitude: null,
        longitude: null,
      });
      setPhotoDraft((current) => {
        if (current?.previewUrl) URL.revokeObjectURL(current.previewUrl);
        return null;
      });
      setSelectedUserIds([]);
      setManualParticipantNames([]);
      setManualParticipantDraft('');
      setParticipantQuery('');
      setStatus(markingMode === 'responsable'
        ? `${participants.length} marcas registradas correctamente por el responsable.`
        : 'Marca registrada correctamente.');
    } catch (submitError) {
      setError(submitError.message || 'No se pudo registrar la asistencia.');
    } finally {
      submitInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <section className="panel attendance-view">
      <header className="attendance-hero">
        <div>
          <span>Control remoto</span>
          <h2>Asistencia</h2>
          <p>Registra ingreso o salida del trabajo con ubicación y hora. En la empresa, por Batallón Colorados o Jesús Aguayo, la foto es opcional.</p>
        </div>
        <div className="attendance-user-card">
          <span className="attendance-user-avatar">{(currentUser?.fullName || currentUser?.username || 'U').slice(0, 1).toUpperCase()}</span>
          <strong>{currentUser?.fullName || currentUser?.username || 'Usuario'}</strong>
          <small>{currentUser?.role || 'Operador'}</small>
        </div>
      </header>

      <section className="attendance-kpis">
        <article>
          <small>Marcas de hoy</small>
          <strong>{todayRecords.length}</strong>
          <span>{getInputDate()}</span>
        </article>
        <article>
          <small>Entradas</small>
          <strong>{todayRecords.filter((record) => record.type === 'entrada').length}</strong>
          <span>Registradas hoy</span>
        </article>
        <article>
          <small>Salidas</small>
          <strong>{todayRecords.filter((record) => record.type === 'salida').length}</strong>
          <span>Registradas hoy</span>
        </article>
      </section>

      <section className="attendance-layout">
        <form className="attendance-card attendance-form" onSubmit={handleSubmit}>
          <div className="attendance-card-head">
            <div>
              <span>Biométrico móvil</span>
              <h3>
                {form.type === 'entrada' ? 'Registrar entrada' : 'Registrar salida'}
                {markingMode === 'responsable' ? ' grupal' : ''}
              </h3>
            </div>
            <strong>{currentTimeLabel}</strong>
          </div>

          <article className={`attendance-punch-card ${form.type}`}>
            <span className="attendance-punch-ring" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 3v9l5 3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth="2" />
              </svg>
            </span>
            <div>
              <small>{todayLabel}</small>
              <strong>
                {markingMode === 'responsable'
                  ? `${form.type === 'entrada' ? 'Entrada' : 'Salida'} como responsable`
                  : form.type === 'entrada' ? 'Entrada del equipo' : 'Salida del equipo'}
              </strong>
              <p>
                {markingMode === 'responsable'
                  ? 'Una sola evidencia respaldará las marcas individuales de todas las personas seleccionadas.'
                  : 'La marca guardará usuario, fecha, hora, ubicación y evidencia.'}
              </p>
            </div>
          </article>

          {!canMark ? (
            <p className="status error">Tu usuario puede ver esta sección, pero no tiene habilitada la marcación.</p>
          ) : null}

          <div className="attendance-mode-panel">
            <span className="attendance-mode-label">Quién realiza la marcación</span>
            <div className="attendance-mode-toggle">
              <button
                type="button"
                className={markingMode === 'personal' ? 'active' : ''}
                onClick={() => setMarkingMode('personal')}
                disabled={!canMark}
              >
                Mi asistencia
              </button>
              <button
                type="button"
                className={markingMode === 'responsable' ? 'active' : ''}
                onClick={() => setMarkingMode('responsable')}
                disabled={!canMark}
              >
                Responsable
              </button>
            </div>
            <small>
              {markingMode === 'responsable'
                ? 'Selecciona a todas las personas cuya entrada o salida registrarás en conjunto.'
                : 'La marca se registrará solamente a nombre de tu usuario.'}
            </small>
          </div>

          {markingMode === 'responsable' ? (
            <section className="attendance-responsible-panel">
              <header>
                <span>
                  <strong>Personas de la marcación</strong>
                  <small>Usuarios registrados y nombres agregados manualmente.</small>
                </span>
                <b>{selectedParticipants.length} seleccionada(s)</b>
              </header>

              <label className="attendance-participant-search">
                Buscar usuarios
                <input
                  type="search"
                  value={participantQuery}
                  onChange={(event) => setParticipantQuery(event.target.value)}
                  placeholder="Buscar por nombre, usuario o rol..."
                />
              </label>

              <div className="attendance-participant-list">
                {filteredSelectableUsers.map((user) => {
                  const userId = String(user.id);
                  const userName = user.fullName || user.username || 'Usuario';
                  return (
                    <label key={userId} className={selectedUserIds.includes(userId) ? 'selected' : ''}>
                      <input
                        type="checkbox"
                        checked={selectedUserIds.includes(userId)}
                        onChange={() => toggleParticipantUser(userId)}
                      />
                      <span className="attendance-participant-avatar" aria-hidden="true">
                        {String(userName).trim().charAt(0).toUpperCase()}
                      </span>
                      <span>
                        <strong>{userName}</strong>
                        <small>{[user.username, getUserDisplayRole(user)].filter(Boolean).join(' · ') || 'Usuario registrado'}</small>
                      </span>
                    </label>
                  );
                })}
                {filteredSelectableUsers.length === 0 ? (
                  <p>{usersLoading ? 'Cargando usuarios...' : 'No se encontraron usuarios registrados.'}</p>
                ) : null}
              </div>

              <div className="attendance-manual-participant">
                <label>
                  Si la persona no tiene usuario
                  <input
                    value={manualParticipantDraft}
                    onChange={(event) => setManualParticipantDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        addManualParticipant();
                      }
                    }}
                    placeholder="Escribe su nombre completo"
                  />
                </label>
                <button type="button" onClick={addManualParticipant}>+ Agregar nombre</button>
              </div>

              {manualParticipantNames.length > 0 ? (
                <div className="attendance-manual-chips">
                  {manualParticipantNames.map((name) => (
                    <span key={name}>
                      {name}
                      <button
                        type="button"
                        onClick={() => setManualParticipantNames((current) => current.filter((entry) => entry !== name))}
                        aria-label={`Quitar a ${name}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          <label>
            Ubicación
            <div className="attendance-location-row">
              <input
                value={form.location}
                onChange={(event) => setForm((current) => ({ ...current, location: event.target.value }))}
                placeholder="Ej: Calle Bolívar y Sucre, salón, domicilio cliente, galpón..."
                required
              />
              <button type="button" onClick={handleUseLocation} disabled={isLocating || !canMark}>
                {isLocating ? 'Buscando...' : 'GPS'}
              </button>
            </div>
            <small className="attendance-field-hint">Puedes usar GPS para sugerir calles o escribir manualmente dónde estás.</small>
          </label>

          <div className="attendance-work-reason">
            <span id="attendance-work-reason-label">Motivo</span>
            <div className="attendance-type-toggle" role="group" aria-labelledby="attendance-work-reason-label">
              {['entrada', 'salida'].map(type => <button key={type} type="button" className={form.type === type ? 'active' : ''} aria-pressed={form.type === type} disabled={!canMark || isSubmitting} onClick={() => setForm(current => ({ ...current, type, reason: getAttendanceWorkReason(type) }))}>{getAttendanceWorkReason(type)}</button>)}
            </div>
          </div>

          <div className="attendance-photo-picker">
            <span className="attendance-photo-title">Evidencia fotográfica</span>
            <small className="attendance-field-hint" role="status">{attendanceNeedsPhoto(form.location) ? 'Fuera de la empresa, toma una foto para respaldar la asistencia.' : 'Ubicación de la empresa · Puedes registrar tu asistencia sin foto por Batallón Colorados o Jesús Aguayo.'}</small>

            {markingMode === 'responsable' && selectedParticipants.length > 1 ? (
              <div className="attendance-group-photo-advice">
                <strong>Foto grupal recomendada</strong>
                <span>
                  Incluye en la foto a las {selectedParticipants.length} personas seleccionadas para que la evidencia sea clara.
                </span>
              </div>
            ) : null}

            <div className="attendance-photo-native-grid">
              <div className="attendance-photo-native-box">
                <strong>📷 Tomar foto</strong>
                <small>Abre la cámara del celular.</small>
                <input
                  id="attendance-photo-camera-input"
                  className="attendance-photo-native-input"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handlePhotoChange}
                  disabled={!canMark}
                  aria-label="Tomar foto con la cámara"
                />
              </div>

            </div>

            {photoDraft ? (
              <small className="attendance-photo-ready">Foto preparada correctamente</small>
            ) : null}
          </div>

          {photoDraft?.previewUrl ? (
            <AttendancePhoto className="attendance-photo-preview" src={photoDraft.previewUrl} alt="Vista previa de asistencia" />
          ) : null}

          {error ? <p className="status error">{error}</p> : null}
          {status ? <p className="status success">{status}</p> : null}

          <button
            type="submit"
            className="attendance-submit"
            disabled={isSubmitting || !canMark || (markingMode === 'responsable' && selectedParticipants.length === 0)}
          >
            {isSubmitting
              ? markingMode === 'responsable' ? 'Registrando grupo...' : 'Registrando...'
              : markingMode === 'responsable'
                ? selectedParticipants.length > 0
                  ? `Registrar ${selectedParticipants.length} asistencia(s)`
                  : 'Selecciona personas'
                : 'Registrar asistencia'}
          </button>
        </form>

        <article className="attendance-card attendance-report">
          <div className="attendance-card-head">
            <div>
              <span>02 · Reporte</span>
              <h3>Marcas registradas</h3>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <strong>{isReportLoading ? '…' : filteredRecords.length}</strong>
              {canManage ? <details className="attendance-actions"><summary aria-label="Opciones de asistencias">⋮</summary><div><button type="button" onClick={() => openManager()}>Crear asistencia</button></div></details> : null}
              <button type="button" className="ghost-button" onClick={() => setHoursOpen(true)} disabled={isReportLoading}>Ver horas</button>
              {canManage && <button type="button" className="ghost-button" onClick={printBasicAttendance} disabled={isPrintingBasic || isReportLoading} title="Imprimir las marcas del rango y filtros seleccionados, agrupadas por trabajador">
                {isPrintingBasic ? 'Preparando reporte...' : 'Imprimir reporte básico'}
              </button>}
{canManage &&               <button
                type="button"
                className="ghost-button"
                onClick={exportAttendanceExcel}
                disabled={isExportingAttendance || isReportLoading || filteredRecords.length === 0}
                title="Generar reporte biométrico completo en Excel con los filtros visibles"
              >
                {isExportingAttendance ? 'Generando Excel...' : 'Generar Excel'}
              </button>}
            </div>
          </div>

          <div className="attendance-filters">
            <input type="date" value={filters.dateFrom} onChange={(event) => setFilters((current) => ({ ...current, dateFrom: event.target.value }))} />
            <input type="date" value={filters.dateTo} onChange={(event) => setFilters((current) => ({ ...current, dateTo: event.target.value }))} />
            <select value={filters.type} onChange={(event) => setFilters((current) => ({ ...current, type: event.target.value }))}>
              <option value="all">Todas</option>
              <option value="entrada">Entradas</option>
              <option value="salida">Salidas</option>
            </select>
<input
              value={filters.query}
              onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
              placeholder="Buscar usuario, motivo o ubicación"
            />
          </div>

          {canManage && <div className="attendance-report-policy">
            <label>Límite por intervalo
              <select value={maxIntervalHours} onChange={(event) => setMaxIntervalHours(Number(event.target.value))} disabled={isExportingAttendance}>
                {[12, 16, 18, 24].map((hours) => <option key={hours} value={hours}>{hours} horas</option>)}
              </select>
            </label>
            <p>El Excel separa horas calculadas, jornadas en curso e incidencias. Los intervalos que superan este límite quedan para revisión y no suman horas. No define el horario laboral.</p>
          </div>}

          <div className="attendance-mobile-records">
            {filteredRecords.map((record) => {
              const photoSource = getAttendancePhotoSource(record);
              return (
              <article key={`mobile-${record.id}`} className="attendance-mobile-record">
                <div>
                  <strong>{record.userName}</strong>
                  <small>{formatAttendanceDateTime(record.capturedAt)}</small>
                  {record.markingMode === 'responsable' ? (
                    <small className="attendance-responsible-record">Responsable: {record.responsibleName || 'Sin identificar'}</small>
                  ) : null}
                </div>
                <span className={`attendance-type ${record.type}`}>{record.type === 'entrada' ? 'Entrada' : 'Salida'}</span>
                <p>{record.location}</p>
                <small>{record.reason}</small>
                {photoSource ? (
                  <button
                    type="button"
                    className="attendance-mobile-photo-button"
                    onClick={() => setPhotoPreview({ src: photoSource, title: `${record.userName} · ${record.type === 'entrada' ? 'Entrada' : 'Salida'}` })}
                    aria-label={`Ver foto de asistencia de ${record.userName}`}
                  >
                    <AttendancePhoto src={photoSource} alt={`Foto de asistencia de ${record.userName}`} />
                    <span>Ver foto</span>
                  </button>
                ) : null}
              </article>
              );
            })}
            {filteredRecords.length === 0 ? (
              <p className="attendance-mobile-empty">Sin marcas en el rango seleccionado.</p>
            ) : null}
          </div>

          <div className="attendance-table-wrap">
            <table className="attendance-table">
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Fecha y hora</th>
                  <th>Usuario</th>
                  <th>Tipo</th>
                  <th>Ubicación / motivo</th>
                  <th>Foto</th>
                  {canManage ? <th aria-label="Opciones" /> : null}
                </tr>
              </thead>
              <tbody>
                {filteredRecords.map((record) => {
                  const photoSource = getAttendancePhotoSource(record);
                  return (
                  <tr key={record.id}>
                    <td><strong>{record.code}</strong></td>
                    <td>{formatAttendanceDateTime(record.capturedAt)}</td>
                    <td>
                      <strong>{record.userName}</strong>
                      <small>{record.role}</small>
                      {record.markingMode === 'responsable' ? (
                        <small className="attendance-responsible-record">
                          Grupo de {record.attendanceGroupSize || 1} · Responsable: {record.responsibleName || 'Sin identificar'}
                        </small>
                      ) : null}
                    </td>
                    <td><span className={`attendance-type ${record.type}`}>{record.type === 'entrada' ? 'Entrada' : 'Salida'}</span></td>
                    <td>
                      <strong>{record.location}</strong>
                      <small>{record.reason}</small>
                    </td>
                    <td>
                      {photoSource ? (
                        <button
                          type="button"
                          className="attendance-thumb-button"
                          onClick={() => setPhotoPreview({ src: photoSource, title: `${record.userName} · ${record.type === 'entrada' ? 'Entrada' : 'Salida'}` })}
                          aria-label={`Ver foto de asistencia de ${record.userName}`}
                        >
                          <AttendancePhoto className="attendance-thumb" src={photoSource} alt={`Foto de asistencia de ${record.userName}`} />
                        </button>
                      ) : '-'}
                    </td>
                    {canManage ? <td><details className="attendance-actions"><summary aria-label={'Opciones de ' + record.code}>⋮</summary><div>
                      <button type="button" disabled={managementBusy} onClick={() => openManager()}>Crear asistencia</button>
                      <button type="button" disabled={managementBusy} onClick={() => openManager(record)}>Editar</button>
                      <button type="button" disabled={managementBusy} onClick={() => deleteManagedAttendance(record)}>Eliminar</button>
                    </div></details></td> : null}
                  </tr>
                  );
                })}
                {filteredRecords.length === 0 ? (
                  <tr><td colSpan={canManage ? 7 : 6}><p className="status">Sin marcas en el rango seleccionado.</p></td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </article>
      </section>
      {hoursOpen && <Suspense fallback={<p role="status">Abriendo horas de asistencia…</p>}><AttendanceHoursModal currentUser={currentUser} filters={filters} maxIntervalHours={maxIntervalHours} onClose={() => setHoursOpen(false)} onCreate={canManage ? () => { setHoursOpen(false); openManager(); } : undefined} /></Suspense>}
      {canManage && basicReportPreview && <div className="orders-modal-backdrop document-preview-backdrop">
        <section className="orders-modal" role="dialog" aria-modal="true" aria-label="Reporte básico de asistencia" style={{ width: 'min(1100px, 96vw)', maxHeight: '94vh' }}>
          <header className="orders-modal-head"><div><h3>Reporte básico de asistencia</h3><p>Entradas y salidas por trabajador, con horas exactas.</p></div><button type="button" className="ghost-button" onClick={() => setBasicReportPreview(null)}>Cerrar</button></header>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', padding: '12px 0' }}><a href={basicReportPreview.url} target="_blank" rel="noopener noreferrer">Abrir / imprimir</a><a href={basicReportPreview.url} download={basicReportPreview.fileName}>Descargar PDF</a></div>
          <iframe title="Reporte básico de asistencia" src={basicReportPreview.url} style={{ width: '100%', height: '70vh', border: 0 }} />
        </section>
      </div>}
      {canManage && managementDraft ? <div className="orders-modal-backdrop">
        <form className="orders-modal receipt-editor-modal" onSubmit={saveManagedAttendance} onClick={event => event.stopPropagation()}>
          <header className="orders-modal-head"><div><h3>{managementDraft.id ? 'Editar asistencia' : 'Crear asistencia'}</h3><p>Usuario, fecha, hora y datos de la marca.</p></div><button type="button" className="orders-modal-close" disabled={managementBusy} onClick={() => setManagementDraft(null)}>×</button></header>
          <div className="receipt-editor-body">
            <label>Usuario<select required value={managementDraft.userId} onChange={event => setManagementDraft(current => ({ ...current, userId: event.target.value }))}>{[currentUser, ...users.filter(user => user.id !== currentUser.id)].map(user => <option key={user.id} value={user.id}>{user.fullName || user.username}</option>)}</select></label>
            <label>Fecha<input type="date" required value={managementDraft.capturedAt.split('T')[0]} onChange={event => setManagementDraft(current => ({ ...current, capturedAt: `${event.target.value}T${current.capturedAt.split('T')[1] || ''}` }))} /></label>
            <label>Hora (24 horas)<input type="text" inputMode="numeric" required pattern="([01][0-9]|2[0-3]):[0-5][0-9]" maxLength={5} placeholder="HH:mm" title="Formato de 24 horas: 00:00 a 23:59. Ejemplo: 18:30" value={managementDraft.capturedAt.split('T')[1] || ''} onChange={event => setManagementDraft(current => ({ ...current, capturedAt: `${current.capturedAt.split('T')[0]}T${attendanceTimeTyping(event.target.value)}` }))} /><small>00:00 a 23:59 · Ejemplo: 18:30</small></label>
            <label>Tipo<select value={managementDraft.type} onChange={event => setManagementDraft(current => ({ ...current, type: event.target.value }))}><option value="entrada">Entrada</option><option value="salida">Salida</option></select></label>
            <label>Ubicacion<input required value={managementDraft.location} onChange={event => setManagementDraft(current => ({ ...current, location: event.target.value }))} /></label>
            <label>Motivo<input required value={managementDraft.reason} onChange={event => setManagementDraft(current => ({ ...current, reason: event.target.value }))} /></label>
            {managementError ? <p className="receipt-editor-error">{managementError}</p> : null}
          </div>
          <footer className="orders-modal-foot"><button type="button" className="ghost-button" disabled={managementBusy} onClick={() => setManagementDraft(null)}>Cancelar</button><button type="submit" className="primary-button" disabled={managementBusy}>{managementBusy ? 'Guardando...' : 'Guardar asistencia'}</button></footer>
        </form>
      </div> : null}
      {photoPreview ? (
        <div className="attendance-photo-modal-backdrop" onClick={() => setPhotoPreview(null)}>
          <section className="attendance-photo-modal" onClick={(event) => event.stopPropagation()} aria-label="Vista previa de foto de asistencia">
            <header>
              <div>
                <span>Evidencia fotográfica</span>
                <h3>{photoPreview.title}</h3>
              </div>
              <button type="button" onClick={() => setPhotoPreview(null)} aria-label="Cerrar foto">×</button>
            </header>
            <AttendancePhoto src={photoPreview.src} alt={photoPreview.title} />
          </section>
        </div>
      ) : null}
    </section>
  );
}

export default AttendanceSection;
