import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAttendanceBasicReport, buildAttendanceBasicReportHtml } from './attendanceBasicReport.js';

const filters = { dateFrom: '2026-12-03', dateTo: '2026-12-04' };
test('groups each worker by identity and preserves exact marks and local date boundaries without pairing', () => {
  const records = [
    { userId: 'b', userName: 'ZULEMA', type: 'salida', capturedAt: '2026-12-04T04:01:09Z' },
    { userId: 'a', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-04T03:59:58Z' },
    { userId: 'a', userName: 'ANA', type: 'entrada', capturedAt: '2026-12-03T04:00:01Z' },
    { userId: 'c', userName: 'ANA', type: 'salida', createdAt: '2026-12-03T06:00:10Z' },
    { userId: 'x', userName: 'Excluded', type: 'entrada', capturedAt: '2026-12-03T03:59:59Z' },
    { userId: 'x', userName: 'Deleted', type: 'entrada', capturedAt: '2026-12-03T15:00:00Z', deletedAt: '2026-12-04' },
    { userName: 'Invalid', type: 'entrada', capturedAt: 'invalid' },
  ];
  const report = buildAttendanceBasicReport(records, filters);
  assert.equal(report.total, 4);
  assert.deepEqual(report.workers.map(x => x.key), ['id:a', 'id:c', 'id:b']);
  assert.deepEqual(report.workers[0].records.map(x => [x.date, x.time, x.type]), [['03/12/2026', '00:00:01', 'entrada'], ['03/12/2026', '23:59:58', 'entrada']]);
  assert.equal(report.workers[2].records[0].date, '04/12/2026');
  assert.equal(buildAttendanceBasicReport(records, { ...filters, type: 'entrada', query: 'ANA' }).total, 2);
  assert.equal(buildAttendanceBasicReport(records, { dateFrom: '2026-12-04', dateTo: '2026-12-04' }).total, 1);
});
test('includes more than the screen limit and escapes names and visible filters', () => {
  const records = Array.from({ length: 1205 }, (_, index) => ({ id: String(index), userId: 'a', userName: '<ANA>', type: 'entrada', capturedAt: '2026-12-03T15:02:03Z' }));
  const report = buildAttendanceBasicReport(records, { ...filters, query: '<ANA>' });
  assert.equal(report.total, 1205);
  const html = buildAttendanceBasicReportHtml(report);
  assert.match(html, /&lt;ANA&gt;/);
  assert.doesNotMatch(html, /<ANA>/);
  assert.match(html, /font-size: 16pt/);
  assert.equal((html.match(/class="time">11:02:03/g) || []).length, 1205);
  assert.match(buildAttendanceBasicReportHtml(buildAttendanceBasicReport([], filters)), /Sin marcas/);
  for (const period of [{ dateFrom: '2026-02-30', dateTo: '2026-03-01' }, { dateFrom: '2026-12-05', dateTo: '2026-12-03' }]) assert.throws(() => buildAttendanceBasicReport([], period), { statusCode: 400 });
});
