import test from 'node:test';import assert from 'node:assert/strict';
import { prepareAllAttendanceSlips } from './attendanceSlipBatchGeneration.js';
const period={dateFrom:'2026-11-01',dateTo:'2026-11-30'};
const state={users:[{id:'m',fullName:'ARACELY SIERRA'},{id:'a',fullName:'ANA PEREZ'},{id:'l',fullName:'LUIS VEGA'},{id:'gone',fullName:'INACTIVO',status:'inactive'}],attendanceRecords:[],cashMovements:[{id:'advance',cashBoxType:'PETTY_CASH',accountingTag:'personnel_advance',amountBs:-100,beneficiaryUserId:'a',createdAt:'2026-11-10T16:00:00Z'}]};
test('generates missing workers, reuses latest legacy slip once, saves identity and is repeatable',async()=>{
 const records=[{id:'old',reference:'L-OLD',personName:'LUIS VEGA',...period,createdAt:'2026-12-01'}, {id:'new',reference:'L-NEW',personName:'luis vega',...period,createdAt:'2026-12-02'}, {id:'oct',personName:'ANA PEREZ',dateFrom:'2026-10-01',dateTo:'2026-10-31',createdAt:'2026-11-01'}];const html=[];
 const archive={list:async()=>records,save:async(buffer,meta)=>{assert.ok(meta.personKey);const row={id:'generated-'+records.length,...meta};records.push(row);return row.id;}};
 const options={state,period,actor:state.users[0],archive,render:async doc=>{html.push(doc.html);return {buffer:Buffer.from('test')};}};
 const first=await prepareAllAttendanceSlips(options);assert.equal(first.generated,2);assert.deepEqual(first.rows.map(r=>r.personName),['ANA PEREZ','ARACELY SIERRA','luis vega']);assert.equal(first.rows[2].id,'new');assert.equal(records.length,5);
 const ana=html.find(s=>s.includes('ANA PEREZ'));assert.match(ana,/<td>Anticipos<\/td><td>100,00<\/td>/);assert.match(ana,/<td>TOTAL PAGADO<\/td><td><\/td>/);assert.equal(ana.includes('undefined'),false);assert.match(ana,/<dt>Total trabajado<\/dt><dd><\/dd>/);
 const second=await prepareAllAttendanceSlips(options);assert.equal(second.generated,0);assert.equal(html.length,2);assert.equal(records.length,5);
});
test('same-name workers require individual identities and cannot share a legacy slip',async()=>{
 const records=[{id:'legacy',personName:'ANA',...period,createdAt:'2026-12-01'}];const options={state:{users:[{id:'1',fullName:'ANA'},{id:'2',fullName:'ANA'}]},period,actor:{fullName:'ARACELY'},archive:{list:async()=>records,save:async(_b,meta)=>{const id=meta.personKey;records.push({id,...meta});return id;}},render:async()=>({buffer:Buffer.from('test')})};
 const result=await prepareAllAttendanceSlips(options);assert.equal(result.generated,2);assert.deepEqual(result.rows.map(r=>r.personKey),['id:1','id:2']);assert.equal((await prepareAllAttendanceSlips(options)).generated,0);
});

test('batch payroll neither reuses nor generates slips for suspended workers with historical attendance',async()=>{
 const suspendedState={users:[{id:'on',fullName:'Activo'},{id:'off',fullName:'Suspendido',status:'suspended'}],attendanceRecords:[{id:'old',userId:'off',userName:'Suspendido',type:'entrada',capturedAt:'2026-11-10T12:00:00Z'}]};
 const saved=[{id:'archived-off',personKey:'id:off',personName:'Suspendido',...period,createdAt:'2026-12-01'}];
 const result=await prepareAllAttendanceSlips({state:suspendedState,period,actor:{fullName:'ARACELY SIERRA'},archive:{list:async()=>saved,save:async(_buffer,metadata)=>{assert.equal(metadata.personKey,'id:on');return 'new-on';}},render:async()=>({buffer:Buffer.from('test')})});
 assert.equal(result.generated,1);assert.deepEqual(result.rows.map(row=>row.personKey),['id:on']);assert.equal(saved.length,1);
});
