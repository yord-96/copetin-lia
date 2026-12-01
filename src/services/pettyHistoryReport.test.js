import test from 'node:test';
import assert from 'node:assert/strict';
import { getWebBridge } from './webBridge.js';
test('printed petty history excludes deleted duplicates from income and expenses and identifies audit rows', async () => {
 const bridge=getWebBridge();
 const common={cashBoxType:'PETTY_CASH',paymentMethod:'efectivo',createdAt:'2026-11-03T12:00:00Z'};
 const movements=[{...common,id:'in',amountBs:411584,cashLedgerSequence:1},{...common,id:'out',amountBs:-407691.8,cashLedgerSequence:2},
 {...common,id:'duplicate1',amountBs:-169,cashLedgerSequence:3,deletedAt:'2026-11-30'}, {...common,id:'duplicate2',amountBs:-29.5,cashLedgerSequence:4,deletedAt:'2026-11-30'}];
 await bridge.__storage.replaceState({cashMovements:movements,settings:{}});
 const result=await bridge.cash.printHistoryReport({cashBoxType:'PETTY_CASH',movements});
 const summary=result.html.match(/<section class="summary">([\s\S]*?)<\/section>/)[1];
 assert.match(summary,/407\.691,80/);assert.match(summary,/3\.892,20/);assert.match(summary,/Anulados \/ eliminados<\/small><strong>2/);
 assert.equal((result.html.match(/>Eliminado<\/span>/g)||[]).length,2);
});
