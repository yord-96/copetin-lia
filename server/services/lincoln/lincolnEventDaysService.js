import { lincolnEventDays, lincolnMultiDayTotals, lincolnPackageDayTotals, validateLincolnEventDays } from '../../../shared/lincolnEventDays.js';
import { getLincolnReservationAvailability } from './lincolnReservationService.js';
export const normalizeLincolnMultiDayEvent = (payload, state, { excludeEventId = '', excludeReservationId = '' } = {}) => {
  const snapshot = payload.contractDocumentSnapshot || {};
  const raw = payload.eventDays ?? snapshot.eventDays;
  if (raw == null || Array.isArray(raw) && !raw.length) return null;
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { statusCode:status, code:'LINCOLN_EVENT_DAYS_INVALID' }); };
  const message = validateLincolnEventDays(raw,state.rooms ?? []);
  if (message) fail(message);
  const days = lincolnEventDays(payload).map(day => {
    const room = state.rooms.find(room => String(room.id) === String(day.roomId));
    if (room.status === 'inactive') fail(`El salón ${room.name} está inactivo.`);
    if (payload.status !== 'cancelled' && !getLincolnReservationAvailability(state,{eventDate:day.eventDate,roomId:day.roomId,excludeEventId,excludeReservationId}).isRoomFree) fail(`El salón ${room.name} no está disponible el ${day.eventDate}.`,409);
    if (!Array.isArray(day.services ?? [])) fail('Lista de servicios inválida.');
    return { ...day, roomId:room.id, roomName:room.name, guestCount:lincolnPackageDayTotals(day).guestCount };
  });
  days.sort((a,b)=>a.eventDate.localeCompare(b.eventDate) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
  const first = days[0];
  const totals = lincolnMultiDayTotals({...snapshot,eventDays:days});
  return { ...payload, contractType:'standard', eventDays:days, eventDate:first.eventDate,
    startTime:first.startTime, durationHours:first.durationHours, roomId:first.roomId, roomName:first.roomName,
    guestCount:totals.guestCount, packageId:first.packageId, packageName:first.packageName,
    totalBs:totals.totalBs,estimatedTotalBs:totals.totalBs,
    contractDocumentSnapshot:{...snapshot,...first,contractType:'standard',eventDays:days,guestCount:totals.guestCount,totals},
  };
};
