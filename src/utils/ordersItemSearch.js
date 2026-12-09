import {contractDocumentMovement} from './contractDocumentMovement.js';
const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export function ordersItemSearchRows(entries, catalog = []) {
 const products = new Map(catalog.map(item => [String(item.id), item]));
 return entries.flatMap(({contract,rental}) => (contract.items?.length ? contract.items : rental?.items || []).map((line,index) => {
  const product=products.get(String(line.itemId));const movement=contractDocumentMovement(line,rental || {});
  const row={key:`${contract.id}:${line.lineKey || index}`,contractId:contract.id,code:contract.contractCode || contract.id,customer:contract.customerName || '',phone:contract.customerPhone || '',eventDate:String(contract.eventDate || '').slice(0,10),address:contract.address || rental?.address || '',responsible:contract.responsibleName || '',status:contract.status || '',name:line.itemName || line.name || product?.name || 'Ítem sin nombre',sku:line.sku || product?.sku || product?.code || '',quantity:Number(line.quantity || 0),unitPriceBs:Number(line.unitPriceBs || 0),day:line.serviceDayLabel || line.serviceDate || '',...movement};
  return {...row,search:normalize([row.name,row.sku,row.code,row.customer,row.phone,row.address,row.responsible,row.day].join(' '))};
 }));
}
export function filterOrdersItemSearchRows(rows, query, movement='all') {
 const words=normalize(query).trim().split(/\s+/).filter(Boolean);
 return rows.filter(row => words.every(word=>row.search.includes(word)) && (movement==='all' || movement==='delivered' && row.delivered || movement==='returned' && row.returned && row.returnedQty>=row.quantity || movement==='pending' && row.delivered && row.returnedQty<row.quantity));
}
