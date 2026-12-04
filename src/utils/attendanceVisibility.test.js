import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttendanceVisibility, isAttendanceUserSuspended } from './attendanceVisibility.js';
import { buildOwnerAttendanceDay } from './ownerTablet.js';
import { buildWorkedHoursRegister } from './workedHoursRegister.js';

test('suspension hides identified and legacy rows while preserving active namesakes and unknown manual workers', () => {
  const visible = createAttendanceVisibility([
    { id: 'off', fullName: 'José Pérez', status: ' SUSPENDED ' },
    { id: 'on', fullName: 'Ana', status: 'active' },
    { id: 'other', fullName: 'Ana', status: 'suspended' },
  ]);
  assert.equal(isAttendanceUserSuspended({ status: 'Suspendido' }), true);
  assert.equal(visible({ userId: 'off', userName: 'Nombre anterior' }), false);
  assert.equal(visible({ personKey: 'id:off', personName: 'Otro nombre' }), false);
  assert.equal(visible({ userName: ' JOSE  PEREZ ' }), false);
  assert.equal(visible({ personName: 'José Pérez' }), false);
  assert.equal(visible({ personKey: 'manual:jose perez' }), false);
  assert.equal(visible({ userId: 'on', userName: 'José Pérez' }), true);
  assert.equal(visible({ userName: 'Ana' }), true);
  assert.equal(visible({ userName: 'Trabajador manual' }), true);
});

test('suspended historical marks cannot repopulate the owner gallery or worked-hours payroll roster', () => {
  const state = { users: [
    { id: 'on', fullName: 'Activo' },
    { id: 'off', fullName: 'Suspendido', status: 'suspended' },
    { id: 'empty', fullName: 'Suspendido sin marcas', status: 'suspended' },
  ], attendanceRecords: ['on', 'off'].flatMap(userId => [
    { id: userId + '-in', userId, userName: userId, type: 'entrada', capturedAt: '2026-12-03T12:00:00Z' },
    { id: userId + '-out', userId, userName: userId, type: 'salida', capturedAt: '2026-12-03T16:00:00Z' },
  ]) };
  const before = JSON.stringify(state);
  const day = buildOwnerAttendanceDay(state, '2026-12-03');
  assert.deepEqual(day.people.map(person => person.key), ['id:on']);
  assert.equal(day.totalMarks, 2);
  const report = buildWorkedHoursRegister(state, { dateFrom: '2026-12-03', dateTo: '2026-12-03' });
  assert.deepEqual(report.rows.map(person => person.id), ['id:on']);
  assert.equal(report.rows[0].minutes, 240);
  assert.equal(JSON.stringify(state), before);
  state.users[1].status = 'active';
  assert.equal(buildOwnerAttendanceDay(state, '2026-12-03').totalMarks, 4);
});
