import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

test('owner day overview only permits active lia and returns users with exact daily marks', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'copetin-owner-day-'));
  process.env.APP_STATE_FILE = path.join(directory, 'state.json'); process.env.APP_INTERNAL_KEY = 'owner-day-test';
  const { default: router } = await import('./state.js');
  const { replaceStateSnapshot } = await import('../storage/fileStateStore.js');
  await replaceStateSnapshot({ users: [{ id: 'lia', username: 'lia', fullName: 'LIA HERBAS' }, { id: 'other', username: 'yordy', fullName: 'YORDY COPA CEREZO' }, { id: 'off', username: 'lia', status: 'inactive' }], attendanceRecords: [{ id: '1', userId: 'other', userName: 'YORDY COPA CEREZO', type: 'entrada', capturedAt: '2026-12-03T12:13:14Z', photoDataUrl: 'private' }] }, null);
  const app = express(); app.use(router); const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const call = (actorId, date = '2026-12-03') => fetch(`http://127.0.0.1:${server.address().port}/__copetin_db/attendance/owner-day?` + new URLSearchParams({ actorId, date }), { headers: { 'X-App-Internal-Key': 'owner-day-test' } });
  try {
    for (const id of ['other', 'off', 'missing']) assert.equal((await call(id)).status, 403);
    assert.equal((await call('lia', 'bad')).status, 400);
    const response = await call('lia'); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const data = await response.json(); assert.equal(data.people.length, 2); assert.equal(data.totalMarks, 1);
    assert.deepEqual(data.people.find(person => person.key === 'id:other').marks, [{ id: '1', type: 'entrada', time: '08:13:14' }]);
    assert.equal(JSON.stringify(data).includes('photoDataUrl'), false);
    assert.equal(JSON.stringify(data).includes('private'), false);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
