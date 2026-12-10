import { organizerEventDays } from '../../../shared/lincolnOrganizerContract.js';
import { getLincolnStateSnapshot } from '../../storage/lincolnStateStore.js';

const asText = (value) => String(value ?? '').trim();
const normalize = (value) => asText(value).toLocaleLowerCase('es-BO');
const money = (value) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(2)) : 0;
};

const reservationStatusLabel = (status) => ({
  lead: 'Interesado',
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  cancelled: 'Anulada',
  converted: 'Convertida',
}[asText(status).toLowerCase()] ?? asText(status || 'Pendiente'));

const contractStatusLabel = (status) => ({
  contract_pending: 'Contrato pendiente',
  contracted: 'Contratado',
  completed: 'Realizado',
  cancelled: 'Anulado',
}[asText(status).toLowerCase()] ?? asText(status || 'Contrato pendiente'));

const activePaymentsForEvent = (state, eventId) => (state.payments ?? []).filter((payment) => (
  asText(payment?.eventId) === asText(eventId) && !payment?.voidedAt
));

const eventFinancial = (state, event) => {
  const paid = activePaymentsForEvent(state, event.id)
    .filter((payment) => ['advance', 'installment', 'balance'].includes(asText(payment.type).toLowerCase()))
    .reduce((total, payment) => total + money(payment.amountBs), 0);
  const total = money(event.totalBs ?? event.estimatedTotalBs ?? 0);
  return { totalBs: total, paidBs: money(paid), balanceBs: Math.max(0, money(total - paid)) };
};

const canonicalEvents = (events = []) => {
  const result = [];
  const seenReservationIds = new Set();
  const seenIds = new Set();
  for (const event of events) {
    if (!event?.id || seenIds.has(String(event.id))) continue;
    const reservationId = asText(event.reservationId);
    if (reservationId && seenReservationIds.has(reservationId)) continue;
    seenIds.add(String(event.id));
    if (reservationId) seenReservationIds.add(reservationId);
    result.push(event);
  }
  return result;
};

const parseSequence = (code) => {
  const match = asText(code).match(/(\d+)$/);
  return match ? Number(match[1]) : 0;
};

const commercialNotesFor = (record = {}) => {
  const stored = Array.isArray(record?.internalCommercialNotes)
    ? record.internalCommercialNotes
        .filter((note) => note && !note.deletedAt && asText(note.note))
        .map((note, index) => ({
          id: asText(note.id) || `note-${asText(record?.id) || 'legacy'}-${index + 1}`,
          note: asText(note.note),
          createdAt: note.createdAt ?? record.updatedAt ?? record.createdAt ?? '',
          createdById: note.createdById ?? null,
          createdByName: note.createdByName ?? '',
          editedAt: note.editedAt ?? null,
          editedById: note.editedById ?? null,
          editedByName: note.editedByName ?? '',
        }))
    : [];
  if (stored.length) {
    return stored.sort((a, b) => asText(b.createdAt).localeCompare(asText(a.createdAt)));
  }
  const legacy = asText(record?.internalCommercialNote);
  if (!legacy) return [];
  return [{
    id: `legacy-${asText(record?.id) || 'record'}`,
    note: legacy,
    createdAt: record.updatedAt ?? record.createdAt ?? '',
    createdById: record.createdById ?? null,
    createdByName: record.createdByName ?? 'Registro histórico',
    editedAt: null,
    editedById: null,
    editedByName: '',
  }];
};

export const getLincolnCommercialOverview = async ({ query = '', status = 'all', from = '', to = '' } = {}) => {
  const snapshot = await getLincolnStateSnapshot();
  const state = snapshot.state;
  const events = canonicalEvents(state.events ?? []);
  const linkedReservationIds = new Set(events.map((event) => asText(event.reservationId)).filter(Boolean));
  const linkedEventIds = new Set(events.map((event) => asText(event.id)).filter(Boolean));

  const reservationRows = (state.reservations ?? [])
    .filter((reservation) => {
      if (asText(reservation.status).toLowerCase() === 'converted') return false;
      if (linkedReservationIds.has(asText(reservation.id))) return false;
      if (asText(reservation.eventId) && linkedEventIds.has(asText(reservation.eventId))) return false;
      return true;
    })
    .map((reservation) => ({
      key: `reservation:${reservation.id}`,
      id: reservation.id,
      kind: 'reservation',
      kindLabel: 'Reserva',
      code: reservation.code,
      clientId: reservation.clientId ?? null,
      clientName: reservation.clientName ?? '',
      clientPhone: reservation.clientPhone ?? '',
      contractor2Name: reservation.contractor2Name ?? reservation.secondContractorName ?? '',
      organizerName: reservation.organizerName ?? '',
      eventType: reservation.eventType ?? '',
      eventDate: reservation.eventDate ?? '',
      startTime: reservation.startTime ?? '',
      roomName: reservation.roomName ?? '',
      guestCount: Number(reservation.guestCount ?? 0),
      totalBs: money(reservation.estimatedTotalBs ?? 0),
      balanceBs: null,
      readyToContract: Number(reservation.reservationPaymentBs ?? 0) > 0
        && !['cancelled', 'converted'].includes(asText(reservation.status).toLowerCase()),
      status: reservation.status ?? 'pending',
      statusLabel: reservationStatusLabel(reservation.status),
      reservationId: reservation.id,
      eventId: null,
      responsibleId: reservation.createdById ?? null,
      responsibleName: reservation.createdByName ?? '',
      internalNotes: commercialNotesFor(reservation),
      internalNote: commercialNotesFor(reservation)[0]?.note ?? '',
      updatedAt: reservation.updatedAt ?? reservation.createdAt ?? '',
    }));

  const contractRows = events.map((event) => {
    const financial = eventFinancial(state, event);
    return {
      key: `contract:${event.id}`,
      id: event.id,
      kind: 'contract',
      kindLabel: 'Contrato',
      code: event.contractCode || event.code,
      contractCode: event.contractCode || '',
      clientId: event.clientId ?? null,
      clientName: event.clientName ?? '',
      clientPhone: event.clientPhone ?? '',
      eventType: event.eventType ?? '',
      eventDate: event.eventDate ?? '',
      eventDates: organizerEventDays(event).map(day=>day.eventDate),
      startTime: event.startTime ?? '',
      roomName: event.roomName ?? '',
      guestCount: Number(event.guestCount ?? 0),
      totalBs: financial.totalBs,
      balanceBs: financial.balanceBs,
      status: event.status ?? 'contract_pending',
      statusLabel: contractStatusLabel(event.status),
      reservationId: event.reservationId ?? null,
      eventId: event.id,
      responsibleId: event.createdById ?? null,
      responsibleName: event.createdByName ?? '',
      internalNotes: commercialNotesFor(event),
      internalNote: commercialNotesFor(event)[0]?.note ?? '',
      updatedAt: event.updatedAt ?? event.createdAt ?? '',
    };
  });

  const q = normalize(query);
  const normalizedStatus = normalize(status || 'all');
  const rows = [...reservationRows, ...contractRows]
    .filter((row) => {
      if (q) {
        const haystack = normalize(`${row.code} ${row.clientName} ${row.clientPhone} ${row.contractor2Name ?? ''} ${row.organizerName ?? ''} ${row.eventType} ${row.roomName} ${row.statusLabel} ${row.responsibleName ?? ''} ${row.internalNote ?? ''}`);
        if (!haystack.includes(q)) return false;
      }
      if (normalizedStatus !== 'all') {
        if (normalizedStatus === 'reservations' && row.kind !== 'reservation') return false;
        else if (normalizedStatus === 'contracts' && row.kind !== 'contract') return false;
        else if (normalizedStatus === 'formalization' && !row.readyToContract) return false;
        else if (!['reservations', 'contracts', 'formalization'].includes(normalizedStatus) && normalize(row.status) !== normalizedStatus) return false;
      }
      if ((from || to) && !(row.eventDates || [row.eventDate]).some(date => (!from || asText(date) >= asText(from)) && (!to || asText(date) <= asText(to)))) return false;
      return true;
    })
    .sort((a, b) => {
      const byDate = asText(b.eventDate).localeCompare(asText(a.eventDate));
      return byDate || asText(b.updatedAt).localeCompare(asText(a.updatedAt));
    });

  const activeReservations = reservationRows.filter((row) => asText(row.status).toLowerCase() !== 'cancelled');
  const interestedReservations = activeReservations.filter((row) => asText(row.status).toLowerCase() === 'lead');
  const readyToContract = activeReservations.filter((row) => row.readyToContract);
  const activeContracts = contractRows.filter((row) => !['cancelled'].includes(asText(row.status).toLowerCase()));
  const sequences = contractRows.map((row) => parseSequence(row.code)).filter((value) => value > 0);
  const currentNumber = sequences.length ? Math.max(...sequences) : 0;
  const statusCounts = {
    all: reservationRows.length + contractRows.length,
    reservations: reservationRows.length,
    contracts: contractRows.length,
    formalization: readyToContract.length,
  };
  [...reservationRows, ...contractRows].forEach((row) => {
    const key = normalize(row.status);
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
  });

  return {
    revision: snapshot.revision,
    summary: {
      reservations: activeReservations.length,
      interested: interestedReservations.length,
      readyToContract: readyToContract.length,
      contracts: activeContracts.length,
      currentNumber,
      nextNumber: currentNumber + 1,
      statusCounts,
    },
    rows,
  };
};
