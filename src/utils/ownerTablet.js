import { createAttendanceVisibility, isAttendanceUserSuspended } from './attendanceVisibility.js';
import { getAttendancePersonKey, getAttendanceRecordMs, formatAttendanceTime, buildAttendanceReportAnalysis } from './attendanceAnalysis.js';
import { validateSlipPrintPeriod } from './attendanceSlipBatch.js';

const active = user => user && !isAttendanceUserSuspended(user) && !user.deletedAt && !['inactive', 'inactivo', 'disabled', 'eliminado'].includes(String(user.status ?? '').trim().toLowerCase());
export const isOwnerTabletUser = user => Boolean(user?.id && active(user) && String(user.username ?? '').trim().toLowerCase() === 'lia');
export const formatOwnerDayLabel = date => new Intl.DateTimeFormat('es-BO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/La_Paz' }).format(new Date(`${date}T12:00:00Z`));
export const getOwnerProfilePhoto = user => {
  const url = String(user?.profilePhotoUrl || user?.avatarUrl || user?.photoUrl || '').trim();
  return /^(?:\/(?!\/)|https?:\/\/)/i.test(url) ? url : '';
};

export function buildOwnerAttendanceDay(state, date) {
  validateSlipPrintPeriod({ dateFrom: date, dateTo: date });
  const visible = createAttendanceVisibility(state.users);
  const people = new Map();
  for (const user of state.users ?? []) {
    if (active(user)) people.set(`id:${user.id}`, { key: `id:${user.id}`, name: user.fullName || user.username || 'Sin nombre', photoUrl: getOwnerProfilePhoto(user), marks: [] });
  }
  const start = Date.parse(`${date}T04:00:00Z`);
  const records = (state.attendanceRecords ?? []).filter(record => !record.deletedAt && visible(record) && ['entrada', 'salida'].includes(record.type)
    && getAttendanceRecordMs(record) >= start && getAttendanceRecordMs(record) < start + 86400000)
    .sort((a, b) => getAttendanceRecordMs(a) - getAttendanceRecordMs(b));
  for (const record of records) {
    const key = getAttendancePersonKey(record);
    const person = people.get(key) ?? { key, name: record.userName || 'Sin nombre', marks: [] };
    person.marks.push({ id: record.id, type: record.type, time: formatAttendanceTime(record.capturedAt ?? record.createdAt) });
    people.set(key, person);
  }
  // Reuse the existing attendance calculation, including cross-midnight context.
  // This read-only view never changes marks, user privileges or stored hours.
  const context = (state.attendanceRecords ?? []).filter(record => !record.deletedAt && visible(record) && getAttendanceRecordMs(record) >= start - 2 * 86400000 && getAttendanceRecordMs(record) < start + 3 * 86400000);
  const analysis = buildAttendanceReportAnalysis({ records, calculationRecords: context, filters: { dateFrom: date, dateTo: date }, maxIntervalHours: 18 });
  for (const person of people.values()) {
    const intervals = analysis.intervals.filter(interval => interval.personKey === person.key);
    person.workedMinutes = intervals.length ? intervals.reduce((total, interval) => total + interval.minutes, 0) : null;
    person.pending = analysis.pending.some(entry => entry.personKey === person.key);
    person.issues = [...new Set(analysis.anomalies.filter(issue => issue.personKey === person.key).map(issue => issue.issue))];
  }
  return { date, totalMarks: records.length, people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'es') || a.key.localeCompare(b.key)) };
}
