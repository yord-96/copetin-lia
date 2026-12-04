import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOwnerAttendanceDay, isOwnerTabletUser, getOwnerProfilePhoto } from './ownerTablet.js';
import { canManageAttendance } from './attendanceManagement.js';

test('tablet workspace is for the active lia login without granting attendance manager privileges', () => {
  const user = { id: 'owner', username: 'LIA', fullName: 'LIA HERBAS' };
  assert.equal(isOwnerTabletUser(user), true);
  assert.equal(canManageAttendance(user), false);
  for (const other of [{ ...user, username: 'another' }, { ...user, status: 'inactive' }, { ...user, deletedAt: '2026-12-01' }, null]) assert.equal(isOwnerTabletUser(other), false);
});
test('detail reuses worked-hour rules across midnight and only uses actual profile pictures', () => {
  const state = { users: [{ id: 'a', fullName: 'ANA', profilePhotoUrl: '/uploads/profiles/ana.webp' }, { id: 'b', fullName: 'BRUNO' }], attendanceRecords: [
    { id: '1', userId: 'a', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-03T22:00:00Z', photoUrl: '/uploads/evidence/not-a-profile.jpg' },
    { id: '2', userId: 'a', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-03T22:00:30Z' },
    { id: '3', userId: 'a', userName: 'ANA', type: 'salida', capturedAt: '2026-12-04T06:00:00Z' },
  ] };
  const original = JSON.stringify(state);
  const day = buildOwnerAttendanceDay(state, '2026-12-03');
  assert.equal(JSON.stringify(state), original);
  const ana = day.people.find(person => person.key === 'id:a');
  assert.equal(ana.workedMinutes, 480);
  assert.equal(ana.marks.length, 2); assert.equal(ana.marks.every(mark => mark.type === 'entrada'), true);
  assert.equal(ana.photoUrl, '/uploads/profiles/ana.webp');
  assert.ok(ana.issues.includes('Posible entrada duplicada'));
  assert.equal(day.people.find(person => person.key === 'id:b').workedMinutes, null);
  assert.equal(day.people.find(person => person.key === 'id:b').photoUrl, '');
  assert.equal(getOwnerProfilePhoto({ photoUrl: 'javascript:alert(1)' }), '');
  assert.equal(buildOwnerAttendanceDay(state, '2026-12-04').people.find(person => person.key === 'id:a').workedMinutes, null);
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
