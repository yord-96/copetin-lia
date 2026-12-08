import test from 'node:test';
import assert from 'node:assert/strict';
import { getWebBridge } from './webBridge.js';

test('server row patches do not serialize unrelated records and isolate incoming rows', async () => {
  const bridge = getWebBridge();
  const unrelated = { id: 'other', toJSON() { throw new Error('Unrelated history was serialized'); } };
  await bridge.__storage.beginBatch({ settings: {}, contracts: [unrelated, { id: 'c', economicLedger: [{ id: 'old' }] }], rentals: [], cashMovements: [] });
  await bridge.__storage.commitBatch();
  try {
    const contract = { id: 'c', economicLedger: [{ id: 'new' }] };
    await bridge.__storage.applyServerRows({ contracts: [contract], cashMovements: [{ id: 'm', amountBs: 200 }] });
    contract.economicLedger[0].id = 'modified-outside';
    await bridge.__storage.applyServerRows({ cashMovements: [{ id: 'm', amountBs: 250 }] });
    delete unrelated.toJSON;
    const rows = await bridge.__storage.exportCollections(['contracts', 'cashMovements']);
    assert.equal(rows.contracts.length, 2);
    assert.equal(rows.contracts[1].economicLedger[0].id, 'new');
    assert.deepEqual(rows.cashMovements, [{ id: 'm', amountBs: 250 }]);
    assert.equal(rows.contracts[0].id, unrelated.id);
  } finally { await bridge.__storage.rollbackBatch(); }
});
