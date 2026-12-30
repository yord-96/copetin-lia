import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { areasFor, itemTeam, weekOf } from '../../src/utils/teamBooks.js';
import { canAccessCompany, getUserRoleIds } from '../../src/utils/permissions.js';
import { hashPassword, buildContractDocumentHtml } from '../../src/services/webBridge.js';
import { getStateStoreInfo, getStateSnapshot, updateStateSnapshot } from '../storage/fileStateStore.js';

const reject = (status,message) => { throw Object.assign(new Error(message),{status}); };
const supervisor=user=>getUserRoleIds(user).some(id=>['admin','super_admin','developer'].includes(id));
function teamOf(row,items){
  const item=items.get(row.itemId);
  return itemTeam({...item,category:item?.category || row.category,itemName:row.itemName}) || 'otros';
}
function actorOf(state,id) {
  const user = state.users.find(u=>u.id===id);
  if (!user || user.deletedAt || user.status!=='active' || !canAccessCompany(user,'copetin') || (!areasFor(user).length && !supervisor(user)))
    reject(403,'Sin acceso a estos libros.');
  return user;
}
function cardFor(r,c,items,area) {
  if (!c || c.deletedAt || c.status!=='aprobado' || r.deletedAt || ['cancelled','anulado'].includes(r.status)
      || r.operational?.inventoryStatus==='anulado') return;
  const history = r.teamBooks?.[area] ?? [];
  const previous = new Map(history.at(-1)?.lines.map(line=>[line.key,line]) ?? []);
  const status = r.status==='returned' ? 'devuelto' : r.operational?.inventoryStatus;
  const lines = [];
  const counts = new Map();
  for (const row of r.items ?? []) {
    const item = items.get(row.itemId);
    if (teamOf(row,items)!==area) continue;
    const qty = Number(row.quantity);
    if (!Number.isSafeInteger(qty) || qty<1) continue;
    const name = row.itemName || item?.name || 'Artículo';
    const base = JSON.stringify([row.itemId || name,row.lineKey || '',row.serviceDayId || '']);
    const key = base+':'+(counts.get(base) || 0);
    counts.set(base,(counts.get(base)||0)+1);
    const old = previous.get(key);
    const initial = !history.length;
    const delivered = Math.min(qty,old?.delivered ?? (initial && ['salio','en_ruta','entregado','retorno_parcial','devuelto'].includes(status) ? qty : 0));
    const ready = Math.min(qty,old?.ready ?? (initial && ['alistado','confirmado'].includes(status) ? qty : delivered));
    const collected = Math.min(delivered,old?.collected ?? (initial && status==='devuelto' ? delivered : 0));
    lines.push({key,name,qty,ready,delivered,collected,observation:row.observation || ''});
  }
  if (!lines.length && area!=="otros") return;
  const stage = !lines.length ? (status==='devuelto'?3:['entregado','retorno_parcial','salio','en_ruta'].includes(status)?2:['alistado','confirmado'].includes(status)?1:0) : ['ready','delivered','collected'].filter(field=>lines.every(l=>l[field]===l.qty)).length;
  const delivery = (c.deliveryDate || r.rentalDate || c.eventDate || '').slice(0,10);
  const pickup = (c.pickupDate || r.dueDate || delivery).slice(0,10);
  const version = createHash('sha256').update(JSON.stringify([history.length,lines,delivery,pickup])).digest('hex');
  return {id:r.id,code:c.contractCode || r.contractCode || r.orderCode,customer:c.customerName || r.customerName,
    delivery,pickup,area,stage,lines,version,address:c.address || r.address || '',
    deliveryTime:c.deliveryWindowStart || r.deliveryWindowStart, pickupTime:c.pickupWindowStart || r.pickupWindowStart,
    history:history.map(({lines,...event})=>event)};
}
export function listCards(state,user,area,day) {
  const general=area==='general' && supervisor(user);
  if (!general && (!areasFor(user).includes(area) || day==='all')) reject(403,'Área no asignada.');
  const [start,end]=day==='all'?[]:weekOf(day);
  const items=new Map(state.items.map(i=>[i.id,i]));
  const contracts=new Map(state.contracts.map(c=>[c.id,c]));
  const rentalContracts=new Map(state.contracts.filter(c=>c.rentalId).map(c=>[c.rentalId,c]));
  const cards=[];
  const rentals=[...state.rentals];
  if(general){
    const linked=new Set(rentals.flatMap(r=>[r.contractId,rentalContracts.get(r.id)?.id]));
    for(const c of contracts.values()) if(!linked.has(c.id) && !c.rentalId)
      rentals.push({id:c.id,contractId:c.id,items:c.items});
  }
  for (const r of rentals) {
    const c=contracts.get(r.contractId) || rentalContracts.get(r.id);
    if (!c || (c.rentalId && c.rentalId!==r.id)) continue;
    const from=c.deliveryDate || r.rentalDate || c.eventDate;
    const until=c.pickupDate || r.dueDate || from;
    if (start && (!from || from.slice(0,10)>end || until.slice(0,10)<start)) continue;
    const areas=general ? new Set((r.items||[]).map(row=>teamOf(row,items))) : new Set([area]);
    if (!areas.size) areas.add('otros');
    for(const section of areas){
      const card=cardFor(r,c,items,section);
      if(card) cards.push(general ? {...card,contractId:c.id,history:undefined,version:undefined,
        lines:card.lines.map(({name,qty})=>({name,qty}))} : card);
    }
  }
  const when = card => card.stage<2 ? card.delivery+(card.deliveryTime||'') : card.pickup+(card.pickupTime||'');
  return cards.sort((a,b)=>when(a).localeCompare(when(b)));
}
export function advance(state,user,body) {
  const {area,day,id,version,quantities,person,note}=body;
  if(area==='general' || supervisor(user)) reject(403,'Mesa de solo lectura.');
  const card=listCards(state,user,area,day).find(row=>row.id===id);
  if (!card || card.version!==version || card.stage===3) reject(409,'La orden cambió. Actualiza el tablero y vuelve a revisar.');
  const field=['ready','delivered','collected'][card.stage];
  const operator=String(person||'').trim();
  if (!operator || operator.length>100 || !Array.isArray(quantities) || quantities.length!==card.lines.length)
    reject(400,'Indica el responsable y las cantidades.');
  let units=0;
  const details=[];
  card.lines.forEach((line,i)=>{
    const n=quantities[i];
    if (!Number.isSafeInteger(n) || n<0 || n>line.qty-line[field]) reject(400,'Revisa las cantidades pendientes.');
    if (n) details.push({name:line.name,quantity:n});
    units+=n;
    line[field]+=n;
  });
  const complete=card.lines.every(l=>l.qty===l[field]);
  if (!units || (!complete && !String(note||'').trim())) reject(400,'Registra unidades y explica lo que queda pendiente.');
  const r=state.rentals.find(row=>row.id===id);
  r.teamBooks ??= {};
  const history=r.teamBooks[area] ??= [];
  history.push({at:new Date().toISOString(),stage:card.stage,actorId:user.id,actor:user.fullName||user.username,
    person:operator,note:String(note||'').trim().slice(0,500),units,complete,details,lines:card.lines});
  return state;
}

export function teamBooksRouter() {
  const router=Router();
  // A restart must not invalidate a verified browser session. Store only
  // digests, outside the public tree and the application state backups.
  const directory=getStateStoreInfo().stateFilePath+'.team-sessions';
  const ttl=10*60*60*1000;
  const digest=value=>createHash('sha256').update(value).digest('hex');
  const sessionPath=key=>path.join(directory,digest(key));
  const stamp=actor=>digest(JSON.stringify([actor.id,actor.passwordHash,actor.passwordChangedAt]));
  function prune(now){
    for(const name of fs.readdirSync(directory)){
      if(!/^[a-f0-9]{64}$/.test(name)) continue;
      const file=path.join(directory,name);
      const stat=fs.statSync(file,{throwIfNoEntry:false});
      if(stat && stat.mtimeMs+ttl<=now) fs.rmSync(file,{force:true});
    }
  }
  const attempts=new Map();
  const run=handler=>async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    try {await handler(req,res);} catch(e){if(e.status) res.status(e.status).json({error:e.message});else next(e);}
  };
  const token=req=>req.get('Authorization')?.replace(/^Bearer /,'');
  router.post('/session',run(async(req,res)=>{
    const now=Date.now();
    for (const [id,entry] of attempts) if (entry.until<=now) attempts.delete(id);
    const id=String(req.body?.id || '');
    const attempt=attempts.get(id) || {count:0,until:now+60000};
    if (attempt.count>=8) reject(429,'Espera un minuto antes de volver a intentar.');
    const {state}=await getStateSnapshot();
    const actor=actorOf(state,id);
    const password=String(req.body.password||'').trim();
    if (!password || hashPassword(password)!==actor.passwordHash) {
      attempt.count++;
      attempts.set(id,attempt);
      reject(401,'Vuelve a iniciar sesión.');
    }
    attempts.delete(id);
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    prune(now);
    const key=randomBytes(32).toString('hex');
    fs.writeFileSync(sessionPath(key),JSON.stringify({id:actor.id,stamp:stamp(actor)}),{flag:'wx',mode:0o600});
    res.json({key});
  }));
  router.delete('/session',run((req,res)=>{
    if(token(req)) fs.rmSync(sessionPath(token(req)),{force:true});
    res.sendStatus(204);
  }));
  function identify(req,state) {
    const key=token(req);
    const confirm=()=>reject(401,'Confirma tu contraseña para acceder a la Mesa de trabajo.');
    if(!/^[a-f0-9]{64}$/.test(key||'')) confirm();
    const file=sessionPath(key);
    const stat=fs.statSync(file,{throwIfNoEntry:false});
    if(!stat || stat.mtimeMs+ttl<=Date.now()) confirm();
    const session=JSON.parse(fs.readFileSync(file,'utf8'));
    const actor=actorOf(state,session.id);
    if (stamp(actor)!==session.stamp) confirm();
    if(Date.now()-stat.mtimeMs>60000) fs.utimesSync(file,new Date(),new Date());
    return actor;
  }
  router.get('/session',run(async(req,res)=>{
    const {state}=await getStateSnapshot();
    res.json({id:identify(req,state).id});
  }));
  function checkDay(day) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))) reject(400,'Fecha no válida.');
  }
  router.get('/preview',run(async(req,res)=>{
    const {state}=await getStateSnapshot();
    if(!supervisor(identify(req,state))) reject(403,'Solo para supervisión.');
    const contract=state.contracts.find(c=>c.id===req.query.contract && !c.deletedAt && c.status==='aprobado');
    if(!contract) reject(404,'Contrato no disponible.');
    const rental=state.rentals.find(r=>contract.rentalId?r.id===contract.rentalId:r.contractId===contract.id) || {items:contract.items||[]};
    const deliveries=(state.deliveries||[]).filter(d=>rental.id && d.rentalId===rental.id);
    res.json({html:buildContractDocumentHtml({contract,rental,deliveries,settings:state.settings,items:state.items,cashMovements:state.cashMovements})});
  }));
  router.get('/',run(async(req,res)=>{
    if(req.query.day!=='all') checkDay(req.query.day);
    const {state}=await getStateSnapshot();
    res.json(listCards(state,identify(req,state),req.query.area,req.query.day));
  }));
  router.post('/',run(async(req,res)=>{
    checkDay(req.body.day);
    const result=await updateStateSnapshot(state=>advance(state,identify(req,state),req.body),undefined,{cloneCollections:['rentals']});
    if (!result.ok) reject(409,'Actualiza el tablero.');
    res.json(listCards(result.state,identify(req,result.state),req.body.area,req.body.day));
  }));
  return router;
}
