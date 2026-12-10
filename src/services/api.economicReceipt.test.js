import test from 'node:test';
import assert from 'node:assert/strict';

test('guarantee application receipt prints without global state synchronization', async () => {
  const originalWindow = globalThis.window, originalFetch = globalThis.fetch;
  const values = new Map();
  globalThis.window = { location: { hostname: 'tucopetin.test', protocol: 'https:' }, localStorage: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key),
  } };
  globalThis.fetch = () => { throw new Error('Printing a local guarantee receipt must not download the database'); };
  try {
    const { api } = await import('./api.js');
    const { getWebBridge } = await import('./webBridge.js');
    await getWebBridge().__storage.applyServerState({ settings: {}, cashMovements: [], contracts: [], rentals: [] }, { replace: true });
    const movement = { id: 'g-1', accountingTag: 'guarantee_damage_application', amountBs: 50,
      type: 'aplicacion_garantia', receiptCode: 'AG-TEST', customerName: 'Cliente', createdAt: '2026-12-08T12:00:00Z' };
    const result = await api.printer.printCashMovementReceipt({ movementId: movement.id, movement });
    assert.equal(result.ok, true);
    assert.match(result.html, /AG-TEST/);
    assert.match(result.html, /50[.,]00/);
    const state = await getWebBridge().__storage.exportCollections(['cashMovements']);
    assert.equal(state.cashMovements.length, 0, 'printing does not create cash income');
  } finally { globalThis.window = originalWindow; globalThis.fetch = originalFetch; }
});

test('server receipt lookup is scoped and an aborted print does not retry or create a payment', async () => {
  const originalWindow=globalThis.window, originalFetch=globalThis.fetch;
  globalThis.window={location:{hostname:'tucopetin.test',protocol:'https:'},localStorage:{getItem:()=>null,setItem:()=>{},removeItem:()=>{}}};
  const calls=[];
  globalThis.fetch=async (url, options)=>{
    calls.push({url,options});
    assert.ok(options.signal instanceof AbortSignal);
    throw new DOMException('Aborted','AbortError');
  };
  try {
    const {api}=await import('./api.js');
    await assert.rejects(api.printer.printCashMovementReceipt({movementId:'receipt-1'}),/El pago registrado se conserva/);
    assert.equal(calls.length,1);
    assert.match(calls[0].url,/receipt-context\/receipt-1$/);
    assert.equal(calls[0].options.method,undefined);
  } finally { globalThis.window=originalWindow; globalThis.fetch=originalFetch; }
});
