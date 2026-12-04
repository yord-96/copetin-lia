import { getAttendancePersonKey, getAttendanceRecordMs, formatAttendanceTime } from './attendanceAnalysis.js';
import { validateSlipPrintPeriod } from './attendanceSlipBatch.js';

const active = user => user && !user.deletedAt && !['inactive', 'inactivo', 'disabled', 'eliminado'].includes(String(user.status ?? '').trim().toLowerCase());
export const isOwnerTabletUser = user => Boolean(user?.id && active(user) && String(user.username ?? '').trim().toLowerCase() === 'lia');

export function buildOwnerAttendanceDay(state, date) {
  validateSlipPrintPeriod({ dateFrom: date, dateTo: date });
  const people = new Map();
  for (const user of state.users ?? []) {
    if (active(user)) people.set(`id:${user.id}`, { key: `id:${user.id}`, name: user.fullName || user.username || 'Sin nombre', marks: [] });
  }
  const start = Date.parse(`${date}T04:00:00Z`);
  const records = (state.attendanceRecords ?? []).filter(record => !record.deletedAt && ['entrada', 'salida'].includes(record.type)
    && getAttendanceRecordMs(record) >= start && getAttendanceRecordMs(record) < start + 86400000)
    .sort((a, b) => getAttendanceRecordMs(a) - getAttendanceRecordMs(b));
  for (const record of records) {
    const key = getAttendancePersonKey(record);
    const person = people.get(key) ?? { key, name: record.userName || 'Sin nombre', marks: [] };
    person.marks.push({ id: record.id, type: record.type, time: formatAttendanceTime(record.capturedAt ?? record.createdAt) });
    people.set(key, person);
  }
  return { date, totalMarks: records.length, people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'es') || a.key.localeCompare(b.key)) };
}
