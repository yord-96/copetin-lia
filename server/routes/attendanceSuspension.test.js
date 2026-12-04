import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

test('suspended workers disappear from attendance and saved slips without deleting historical evidence', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'attendance-suspension-'));
  process.env.APP_STATE_FILE = path.join(root, 'state.json');
  process.env.ATTENDANCE_SLIPS_DIR = path.join(root, 'slips');
  process.env.APP_INTERNAL_KEY = 'suspension-test';
  const { default: stateRouter } = await import('./state.js');
  const { default: documentsRouter } = await import('./documents.js');
  const { replaceStateSnapshot, getAttendanceStateSnapshot } = await import('../storage/fileStateStore.js');
  const archive = await import('../storage/attendanceSlipStore.js');
  const manager = { id: 'manager', fullName: 'ARACELY SIERRA', status: 'active' };
  const state = { users: [manager, { id: 'off', fullName: 'José Pérez', status: 'suspended' }], attendanceRecords: [
    { id: 'on', userId: 'manager', type: 'entrada', capturedAt: '2026-12-03T12:00:00Z' },
    { id: 'off', userId: 'off', type: 'entrada', capturedAt: '2026-12-03T12:00:00Z' },
    { id: 'legacy', userName: 'JOSE PEREZ', type: 'salida', capturedAt: '2026-12-03T16:00:00Z' },
  ] };
  await replaceStateSnapshot(state, null);
  const original = JSON.stringify((await getAttendanceStateSnapshot()).state);
  const pdf = Buffer.from('%PDF-original');
  const ids = await Promise.all([
    archive.saveAttendanceSlip(pdf, { personKey: 'id:off', personName: 'Nombre anterior' }, manager),
    archive.saveAttendanceSlip(pdf, { personName: 'José Pérez' }, manager),
    archive.saveAttendanceSlip(pdf, { personKey: 'id:manager', personName: manager.fullName }, manager),
  ]);
  const app = express(); app.use(express.json()); app.use(stateRouter); app.use(documentsRouter);
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const call = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/__copetin_db/${route}`, {
    method: body ? 'POST' : 'GET', headers: { 'X-App-Internal-Key': 'suspension-test', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    assert.deepEqual((await (await call('attendance?actorId=manager')).json()).records.map(row => row.id), ['on']);
    assert.deepEqual((await (await call('attendance/slips?actorId=manager')).json()).map(row => row.id), [ids[2]]);
    for (const id of ids.slice(0, 2)) assert.equal((await call(`attendance/slips/${id}?actorId=manager`)).status, 404);
    for (const slip of [{ personKey: 'id:off' }, { personName: 'José Pérez' }]) {
      assert.equal((await call('documents/render-pdf', { actorId: 'manager', slip, html: '<p>test</p>' })).status, 409);
    }
    assert.equal((await archive.listAttendanceSlips()).length, 3);
    assert.equal(JSON.stringify((await getAttendanceStateSnapshot()).state), original);
    state.users[1].status = 'active';
    await replaceStateSnapshot(state, (await getAttendanceStateSnapshot()).revision);
    assert.equal((await (await call('attendance?actorId=manager')).json()).records.length, 3);
    assert.equal((await (await call('attendance/slips?actorId=manager')).json()).length, 3);
    assert.deepEqual(Buffer.from(await (await call(`attendance/slips/${ids[0]}?actorId=manager`)).arrayBuffer()), pdf);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
});
