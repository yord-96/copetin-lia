import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
test('workers can view everyone and filter by colleague while archived slips remain restricted to managers', async () => {
 const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'attendance-private-'));
 process.env.APP_STATE_FILE = path.join(directory, 'state.json'); process.env.APP_INTERNAL_KEY = 'test-private'; process.env.ATTENDANCE_SLIPS_DIR = path.join(directory, 'slips');
 let server;
 try {
 const { default: router } = await import('./state.js');
 const { replaceStateSnapshot } = await import('../storage/fileStateStore.js');
 const store = await import('../storage/attendanceSlipStore.js');
 const manager = { id: 'm', fullName: 'Aracely Sierra', status: 'active' };
 await replaceStateSnapshot({ users: [manager, { id: 'a', fullName: 'A' }, { id: 'b', fullName: 'B' }], attendanceRecords: [{ id: '1', userId: 'a', capturedAt: '2026-11-20T12:00:00Z' }, { id: '2', userId: 'b', capturedAt: '2026-11-20T12:00:00Z' }] }, null);
 const app = express(); app.use(router); server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
 const call = (route, method = 'GET') => fetch('http://127.0.0.1:' + server.address().port + '/__copetin_db/attendance' + route, { method, headers: { 'X-App-Internal-Key': 'test-private' } });
 assert.equal((await call('')).status, 403);
 const own = await (await call('?actorId=a')).json(); assert.deepEqual(own.records.map(r => r.userId).sort(), ['a', 'b']);
 assert.deepEqual((await (await call('?actorId=a&userId=b')).json()).records.map(r => r.userId), ['b']);
 assert.equal((await (await call('?actorId=m')).json()).records.length, 2);
 const pdf = Buffer.from('%PDF-archived-original');
 const id = await store.saveAttendanceSlip(pdf, { reference: 'BP-test', personName: 'A' }, manager);
 assert.equal((await call('/slips?actorId=a')).status, 403);
 assert.equal((await call('/slips/' + id + '?actorId=a')).status, 403);
 const rows = await (await call('/slips?actorId=m')).json(); assert.equal(rows.length, 1); assert.equal(rows[0].pdf, undefined);
 assert.deepEqual(Buffer.from(await (await call('/slips/' + id + '?actorId=m')).arrayBuffer()), pdf);
 assert.equal((await call('/slips/' + id + '?actorId=a', 'DELETE')).status, 403);
 assert.equal((await call('/slips/' + id + '?actorId=m', 'DELETE')).status, 200);
 assert.equal((await call('/slips/' + id + '?actorId=m')).status, 404);
 } finally { if (server) await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); }
});
