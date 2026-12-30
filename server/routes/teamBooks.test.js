import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { itemTeam,weekOf } from '../../src/utils/teamBooks.js';
import { canAccessTab,getDefaultTabForUser } from '../../src/utils/permissions.js';

test('categorías y semanas se mantienen separadas',()=>{
  assert.equal(itemTeam({category:'GASAS',name:'Mantel'}),'gasas');
  assert.equal(itemTeam({category:'CAMINITOS',name:'Camino gasa'}),'manteleria');
  assert.equal(itemTeam({category:'COJINES'}),'cojines');
  assert.equal(itemTeam({category:'CRISTALERÍA'}),'cristaleria');
  assert.equal(itemTeam({category:'MESA',name:'Mesa de vidrio'}),'mobiliario');
  assert.deepEqual(weekOf('2027-01-03'),['2026-12-28','2027-01-03']);
});
test('libros por área, permisos, parciales, historial, concurrencia y ampliación',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'team-books-'));
  process.env.APP_STATE_FILE=path.join(dir,'state.json');
  process.env.APP_INTERNAL_KEY='booksTest';
  const {default:router}=await import('./state.js');
  const {getStateSnapshot,replaceStateSnapshot,updateStateSnapshot}=await import('../storage/fileStateStore.js');
  const {hashPassword}=await import('../../src/services/webBridge.js');
  const user={id:'u',username:'prueba',fullName:'Rosa',passwordHash:hashPassword('prueba-123'),roleIds:['equipo_gasas','equipo_cojines'],status:'active'};
  assert.equal(getDefaultTabForUser(user),'libros');
  assert.equal(canAccessTab(user,'caja'),false);
  assert.equal(canAccessTab(user,'libros'),true);
  const items=['Gasas','Cojines','Mantelería','Cristalería'].map((name,i)=>({name,category:name,id:'i'+i}));
  const contracts=['aprobado','pendiente','anulado','aprobado','aprobado','aprobado','aprobado'].map((status,i)=>({
    id:'c'+i,contractCode:'4'+i,status,deliveryDate:i===3?'2027-01-06':'2026-12-27',pickupDate:i===3?'2027-01-07':'2026-12-29'}));
  const rentals=contracts.map(({id},i)=>({id:'r'+i,contractId:id,operational:{inventoryStatus:({4:'confirmado',5:'salio',6:'devuelto'})[i]||'pendiente'},
    items:items.map(it=>({itemId:it.id,itemName:it.name,quantity:4,unitPriceBs:150}))}));
  await replaceStateSnapshot({users:[user,{...user,id:'admin',username:'admin',roleIds:['admin']}],items,contracts,rentals,settings:{},deliveries:[],cashMovements:[],clients:[],inventoryMovements:[]});
  const app=express();app.use(express.json(),router);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{server.close();await fs.rm(dir,{recursive:true,force:true});});
  let key='';
  const call=async(suffix,body)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/__copetin_db/team-books'+suffix,{
      method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-App-Internal-Key':'booksTest',Authorization:'Bearer '+key},
      body:body?JSON.stringify(body):undefined});
    return [res.status,await res.json()];
  };
  const {teamBooksRouter}=await import('./teamBooks.js');
  // A new router has no in-memory state from the login request.
  app.use('/restarted',teamBooksRouter());
  const restored=(method='GET')=>fetch('http://127.0.0.1:'+server.address().port+'/restarted/session',{
    method,headers:{Authorization:'Bearer '+key}});
  const query='?day=2026-12-29&area=';
  assert.equal((await call(query+'gasas'))[0],401);
  assert.equal((await call('/session',{id:'u',password:'incorrecta'}))[0],401);
  key=(await call('/session',{id:'u',password:'prueba-123'}))[1].key;
  assert.ok(key);
  assert.equal((await call(query+'general'))[0],403);
  assert.equal((await call('/preview?contract=c0'))[0],403);
  assert.equal((await restored()).status,200);
  assert.equal((await restored('DELETE')).status,204);
  assert.equal((await call(query+'gasas'))[0],401);
  key=(await call('/session',{id:'u',password:'prueba-123'}))[1].key;
  const teamKey=key;
  key=(await call('/session',{id:'admin',password:'prueba-123'}))[1].key;
  assert.equal((await call(query+'general'))[1].length,16);
  assert.equal((await call('?day=all&area=general'))[1].length,20);
  assert.ok((await call('/preview?contract=c0'))[1].html);
  assert.equal((await call('',{area:'general',day:'2026-12-29'}))[0],403);
  assert.equal((await call(query+'gasas'))[0],403);
  await updateStateSnapshot(s=>{s.users[1].passwordHash=hashPassword('otra-clave');return s;});
  assert.equal((await restored()).status,401);
  key=teamKey;
  assert.equal((await call(query+'manteleria'))[0],403);
  let [status,rows]=await call(query+'gasas');
  assert.equal(status,200);
  assert.deepEqual(rows.map(c=>c.stage).sort(),[0,1,2,3]);
  assert.equal(rows[0].lines.length,1);
  assert.ok(!JSON.stringify(rows).includes('unitPriceBs'));
  const card=()=>rows.find(c=>c.id==='r0');
  const record=async(n,expected,version=card().version)=>{
    const [code,result]=await call('',{day:'2026-12-29',area:'gasas',id:'r0',version,person:'María',actorId:'fake',quantities:[n],note:'prueba'});
    assert.equal(code,expected,JSON.stringify(result.error));
    if(code===200) rows=result;
  };
  const first=card().version;
  await record(4,200);assert.equal(card().stage,1);
  await record(4,409,first);
  await record(2,200);assert.equal(card().stage,1);
  await record(3,400);await record(2,200);assert.equal(card().stage,2);
  await record(1,200);assert.equal(card().stage,2);
  await record(3,200);assert.equal(card().stage,3);
  assert.equal(card().history.length,5);
  assert.equal(card().history[4].actor,'Rosa');
  assert.equal(card().history[4].person,'María');
  assert.equal((await call(query+'cojines'))[1].find(c=>c.id==='r0').stage,0);
  assert.equal((await getStateSnapshot()).state.rentals[0].operational.inventoryStatus,'pendiente');
  await updateStateSnapshot(s=>{s.rentals[0].items[0].quantity++;return s;});
  rows=(await call(query+'gasas'))[1];
  assert.equal(card().stage,0);assert.equal(card().lines[0].collected,4);
  await updateStateSnapshot(s=>{s.users[0].status='suspended';return s;});
  assert.equal((await call(query+'gasas'))[0],403);
});
