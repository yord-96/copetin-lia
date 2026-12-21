import { useEffect, useRef, useState } from 'react';

export default function ProductEditor({ line, editing, available, previous, covered, demand, skip, formatBs, subtotal, onClose, onSave }) {
  const dialog = useRef(null);
  const quantityInput = useRef(null);
  const courtesy = line.lineType === 'courtesy';
  const [qty, setQty] = useState(String(line.quantity));
  const [price, setPrice] = useState(String(line.unitPriceBs));
  const [discount, setDiscount] = useState(Number(line.discountPercent || 0));
  const [note, setNote] = useState(line.observation || '');
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    quantityInput.current.select();
    return () => node.close();
  }, []);
  const quantity = Number(qty);
  const requested = demand(quantity);
  const missing = Math.max(0, requested - available - covered);
  const gross = quantity * Number(price);
  const total = gross - Number((gross * discount / 100).toFixed(2));
  const fields = { quantity, unitPriceBs: Number(price), discountPercent: discount, observation: note.trim() };
  const save = supplier => {
    if (!dialog.current) return;
    for (const input of dialog.current.querySelectorAll('input')) if (!input.reportValidity()) return;
    onSave(fields, supplier, requested, missing);
  };
  return <dialog ref={dialog} className="product-config" aria-labelledby="config-title"
    onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        save(false);
      }
    }}>
    <header><div><small>{courtesy ? 'Cortesía' : editing ? 'Editar producto' : 'Agregar producto'} · {line.item.sku || line.item.category}</small>
      <h2 id="config-title">{line.item.name}</h2></div>
      <button type="button" aria-label="Cerrar ficha" onClick={onClose}>×</button></header>
    {skip ? <p>{skip}</p> : <div className="config-grid config-stock">
      <span>Para la fecha<b>{available}</b></span><span>Ahora<b>{line.item.availableStock ?? 0}</b></span><span>Reservas previas<b>{previous}</b></span>
    </div>}
    <div className="config-grid">
      <label>{editing ? 'Cantidad total' : 'Cantidad'}<input ref={quantityInput} type="number" required min="1" max="100000" step="1" value={qty} onChange={e => setQty(e.target.value)} /></label>
      <label>Precio unitario (Bs)<input type="number" required min="0" step="0.01" disabled={courtesy} value={price} onChange={e => setPrice(e.target.value)} /></label>
      <label>Descuento<select disabled={courtesy} value={discount} onChange={e => setDiscount(Number(e.target.value))}>
        {[...new Set([0,5,7,10,15,20,25,30,40,50,60,70,75,discount])].map(n => <option key={n} value={n}>{n}%</option>)}
      </select></label>
    </div>
    <label>Observación<input placeholder="Opcional" value={note} onChange={e => setNote(e.target.value)} /></label>
    {!skip && <div className="config-supply" data-short={missing > 0}>
      <span role="status">{missing === 1 ? 'Falta 1 unidad por cubrir' : missing ? 'Faltan ' + missing + ' u. por cubrir' : 'Disponibilidad cubierta'}
        <small>Demanda total {requested} u. · Proveedores {covered} u.</small></span>
      <button type="button" onClick={() => save(true)}>{editing ? 'Guardar' : 'Agregar ítem'} y asignar proveedor</button>
    </div>}
    <footer><span>Subtotal<b>{formatBs(subtotal({...line, ...fields, lineTotalBs: total}))}</b></span>
      <button type="button" onClick={onClose}>Cancelar</button>
      <button type="button" className="config-save" onClick={() => save(false)}>{editing ? 'Guardar cambios' : 'Agregar'}</button>
    </footer>
  </dialog>;
}
