import {useEffect, useMemo, useState} from 'react';
import {ordersItemSearchRows, filterOrdersItemSearchRows} from '../../utils/ordersItemSearch.js';
import './OrdersItemSearchPanel.css';
const date=value=>value ? value.split('-').reverse().join('/') : 'Sin fecha';
export default function OrdersItemSearchPanel({data,catalog,onClose}) {
 useEffect(() => {
  const previous = document.activeElement;
  const closeOnEscape = event => { if (event.key === 'Escape') onClose(); };
  document.addEventListener('keydown', closeOnEscape);
  return () => { document.removeEventListener('keydown', closeOnEscape); previous?.focus?.(); };
 }, [onClose]);
 const [query,setQuery]=useState('');const [movement,setMovement]=useState('all');const [page,setPage]=useState(0);
 const rows=useMemo(()=>ordersItemSearchRows(data.entries || [],catalog),[data.entries,catalog]);
 const filtered=useMemo(()=>filterOrdersItemSearchRows(rows,query,movement),[rows,query,movement]);
 const pageCount=Math.max(1,Math.ceil(filtered.length/50));const currentPage=Math.min(page,pageCount-1);const visible=filtered.slice(currentPage*50,currentPage*50+50);
 return <div className="orders-item-search-backdrop"><section role="dialog" aria-modal="true" aria-labelledby="orders-item-search-title" className="orders-item-search-panel">
 <header><div><h2 id="orders-item-search-title">Panel de búsqueda</h2><p>{date(data.from)} al {date(data.to)} · {data.contractCount} contratos del filtro seleccionado</p></div><button type="button" className="ghost-button" onClick={onClose}>Cerrar</button></header>
 <div className="orders-item-search-controls"><label>Buscar ítem, código, contrato, cliente o lugar<input autoFocus type="search" value={query} onChange={event=>{setQuery(event.target.value);setPage(0);}} placeholder="Ej.: copa dorada, 1225, Daniela..." /></label><label>Entrega / devolución<select value={movement} onChange={event=>{setMovement(event.target.value);setPage(0);}}><option value="all">Todos</option><option value="delivered">Con entrega registrada</option><option value="pending">Entregados con devolución pendiente</option><option value="returned">Devueltos completos</option></select></label></div>
 {data.loading ? <p role="status">Cargando contratos e ítems completos…</p> : data.error ? <p role="alert">{data.error}</p> : <>
 <p className="orders-item-search-summary"><b>{filtered.length}</b> líneas · <b>{new Set(filtered.map(row=>row.contractId)).size}</b> contratos · <b>{filtered.reduce((sum,row)=>sum+row.quantity,0)}</b> unidades. E: entrega registrada · DEV: devuelto / contratado.</p>
 <div className="orders-item-search-table"><table><thead><tr><th>Ítem / código</th><th>Cant.</th><th>E</th><th>DEV</th><th>Precio unit.</th><th>Contrato / estado</th><th>Cliente / teléfono</th><th>Evento</th><th>Lugar</th><th>Responsable</th></tr></thead><tbody>{visible.map(row=><tr key={row.key}><td><strong>{row.name}</strong><small>{row.sku} {row.day}</small></td><td>{row.quantity}</td><td>{row.delivered?'✓':'—'}</td><td>{row.returned?`${row.returnedQty}/${row.quantity}`:'—'}</td><td>Bs {row.unitPriceBs.toLocaleString('es-BO',{minimumFractionDigits:2,maximumFractionDigits:2})}</td><td><b>{row.code}</b><small>{row.status}</small></td><td>{row.customer}<small>{row.phone}</small></td><td>{date(row.eventDate)}</td><td>{row.address || 'Sin ubicación'}</td><td>{row.responsible || 'Sin responsable'}</td></tr>)}</tbody></table>{!filtered.length?<p>No hay ítems que coincidan con la búsqueda.</p>:null}</div>
 <footer><button type="button" className="ghost-button" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>Anterior</button><span>Página {currentPage+1} de {pageCount} · hasta 50 líneas por página</span><button type="button" className="ghost-button" disabled={currentPage+1>=pageCount} onClick={()=>setPage(currentPage+1)}>Siguiente</button></footer></>}
 </section></div>;
}
