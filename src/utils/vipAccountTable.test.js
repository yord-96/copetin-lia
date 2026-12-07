import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVipAccountTable, isVipContractInCurrentPeriod } from './vipAccountTable.js';

test('unified table includes all merged contracts and funding without inventing VIP debits', () => {
  const data = { summary: { balanceDifferenceBs: 20 }, rows: [
    { id: 'primary', code: '1', orderCode: 'OS1', eventDate: '2026-12-01' },
    { id: 'victoria', code: '2', eventDate: '2026-11-24' },
    { id: 'jardin', code: '3', eventDate: '2027-07-17' },
  ], movements: [
    { id: 'fund', createdAt: '2026-11-20', amountBs: 100, calculatedBalanceBs: 100 },
    { id: 'pay', createdAt: '2026-11-25', sourceId: 'OS1', amountBs: -30, calculatedBalanceBs: 70 },
    { id: 'pay2', createdAt: '2026-11-26', contractCode: '1', amountBs: -10, calculatedBalanceBs: 60 },
  ] };
  const before = JSON.stringify(data);
  const entries = buildVipAccountTable(data);
  assert.equal(entries.length, 5);
  assert.equal(entries.filter(row => row.showContract).length, 3);
  assert.deepEqual(entries.filter(row => row.showContract).map(row => row.contract.id).sort(), ['jardin', 'primary', 'victoria']);
  assert.equal(entries.find(row => row.contract?.id === 'victoria').balanceBs, 120);
  assert.equal(entries.at(-1).balanceBs, 80);
  assert.equal(entries.at(-1).movement, undefined);
  assert.equal(entries.filter(row => row.movement).length, 3);
  assert.equal(JSON.stringify(data), before);
});

test('an October 31 event settled in November remains in the current VIP account without a second debit', () => {
  const contract = { id: '4228', code: '4228', orderCode: 'OS-00437', eventDate: '2026-10-31' };
  const data = { client: { cutover: { cutoffDate: '2026-10-31' } }, summary: { balanceDifferenceBs: 0 }, rows: [contract], movements: [
    { id: 'opening', amountBs: 34612.85, calculatedBalanceBs: 34612.85, createdAt: '2026-10-31T16:00:00Z' },
    { id: 'settlement', sourceId: 'rental-4228', orderCode: 'OS-00437', amountBs: -12884.3, calculatedBalanceBs: 21728.55, createdAt: '2026-11-03T16:00:00Z' },
  ] };
  const before = JSON.stringify(data);
  assert.equal(isVipContractInCurrentPeriod(contract, data), true);
  assert.equal(isVipContractInCurrentPeriod({ id: 'old', eventDate: '2026-10-31' }, data), false);
  assert.equal(isVipContractInCurrentPeriod({ id: 'future', eventDate: '2026-12-31' }, data), true);
  const entries = buildVipAccountTable(data);
  assert.equal(entries.length, 2);
  assert.equal(entries.find(entry => entry.contract)?.movement.id, 'settlement');
  assert.equal(entries.at(-1).balanceBs, 21728.55);
  assert.equal(JSON.stringify(data), before);
});

test('period selection respects the Bolivia cutoff and ignores archived applications and unrelated contracts', () => {
  const contract = { id: 'old', code: '4228', eventDate: '2026-10-31' };
  const data = { client: { cutover: { cutoffDate: '2026-10-31' } }, movements: [
    { sourceId: 'other', createdAt: '2026-11-03' },
    { sourceId: 'old', createdAt: '2026-11-01T02:00:00Z' },
    { sourceId: 'old', createdAt: '2026-11-03', deletedAt: '2026-11-04' },
  ] };
  assert.equal(isVipContractInCurrentPeriod(contract, data), false);
  data.movements.push({ contractCode: '4228', createdAt: '2026-11-01T04:00:00Z' });
  assert.equal(isVipContractInCurrentPeriod(contract, data), true);
  assert.equal(isVipContractInCurrentPeriod(contract, {}), true);
});
