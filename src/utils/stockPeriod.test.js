import test from 'node:test';
import assert from 'node:assert/strict';
import { isPastStockPeriod } from './stockPeriod.js';

const event = { eventDate: '2026-12-20', deliveryDate: '2026-12-20', pickupDate: '2026-12-21' };
test('un evento de ayer sigue requiriendo stock y proveedor hasta el día del recojo inclusive', () => {
  assert.equal(isPastStockPeriod(event, '2026-12-20'), false);
  assert.equal(isPastStockPeriod(event, '2026-12-21'), false);
  assert.equal(isPastStockPeriod(event, '2026-12-22'), true);
});
test('el recojo por coordinar usa la fecha del evento al igual que la aprobación', () => {
  assert.equal(isPastStockPeriod({ ...event, pickupDateMode: 'coordinate' }, '2026-12-21'), true);
  assert.equal(isPastStockPeriod({}, '2026-12-21'), false);
});
