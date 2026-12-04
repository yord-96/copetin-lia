import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOwnerAttendanceDay, isOwnerTabletUser } from './ownerTablet.js';
import { canManageAttendance } from './attendanceManagement.js';

test('tablet workspace is for the active lia login without granting attendance manager privileges', () => {
  const user = { id: 'owner', username: 'LIA', fullName: 'LIA HERBAS' };
  assert.equal(isOwnerTabletUser(user), true);
  assert.equal(canManageAttendance(user), false);
  for (const other of [{ ...user, username: 'another' }, { ...user, status: 'inactive' }, { ...user, deletedAt: '2026-12-01' }, null]) assert.equal(isOwnerTabletUser(other), false);
});
test('gallery includes unmarked users, keeps identities distinct and filters the Bolivia day without truncation', () => {
  const state = { users: [{ id: 'a', fullName: 'ANA' }, { id: 'b', fullName: 'ANA' }, { id: 'c', fullName: 'CARLOS' }, { id: 'off', fullName: 'INACTIVE', status: 'inactive' }], attendanceRecords: [
    { id: 'start', userId: 'a', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-03T04:00:01Z' },
    { id: 'end', userId: 'a', userName: 'ANA', type: 'salida', capturedAt: '2026-12-04T03:59:59Z', responsibleName: 'CARLOS' },
    { id: 'next', userId: 'b', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-04T04:00:00Z' },
    { id: 'old', userId: 'b', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-03T03:59:59Z' },
    { id: 'deleted', userId: 'a', type: 'entrada', capturedAt: '2026-12-03T12:00:00Z', deletedAt: '2026-12-03' },
    { id: 'manual', userName: 'INVITADO', type: 'entrada', capturedAt: '2026-12-03T10:00:00Z', photoDataUrl: 'private' },
  ] };
  const result = buildOwnerAttendanceDay(state, '2026-12-03');
  assert.equal(result.totalMarks, 3); assert.equal(result.people.length, 4);
  assert.deepEqual(result.people.find(p => p.key === 'id:a').marks.map(m => m.time), ['00:00:01', '23:59:59']);
  assert.equal(result.people.find(p => p.key === 'id:b').marks.length, 0);
  assert.equal(result.people.find(p => p.key === 'id:c').marks.length, 0);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(buildOwnerAttendanceDay(state, '2026-12-04').totalMarks, 1);
  assert.throws(() => buildOwnerAttendanceDay(state, '2026-02-30'), { statusCode: 400 });
  state.attendanceRecords = Array.from({ length: 1205 }, (_, id) => ({ id, userId: 'a', type: 'entrada', capturedAt: '2026-12-03T12:00:00Z' }));
  assert.equal(buildOwnerAttendanceDay(state, '2026-12-03').totalMarks, 1205);
});
