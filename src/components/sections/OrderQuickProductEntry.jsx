import { forwardRef, useImperativeHandle, useRef, useState } from 'react';

const OrderQuickProductEntry = forwardRef(function OrderQuickProductEntry({ entries, onAdd, formatBs }, ref) {
  const [selectedId, setSelectedId] = useState(entries[0]?.id ?? '');
  const [quantity, setQuantity] = useState('1');
  const productRef = useRef(null);
  const quantityRef = useRef(null);
  useImperativeHandle(ref, () => ({ focusFirst: () => productRef.current?.focus() }), []);
  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0];
  const add = () => {
    if (!selected || !quantityRef.current?.reportValidity()) return;
    onAdd(selected.item, Number(quantity));
  };
  return <section className="orders-quick-product-entry" aria-label="Captura rápida de productos">
    <label>Producto<select ref={productRef} value={selected?.id ?? ''} onChange={event => setSelectedId(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); quantityRef.current?.focus(); quantityRef.current?.select(); } }}>
      {entries.slice(0, 40).map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {entry.item.sku || entry.item.itemColor || entry.item.category} · {formatBs(entry.item.rentalPriceBs)}</option>)}
    </select></label>
    <label>Cantidad<input ref={quantityRef} aria-label="Cantidad para captura rápida" type="number" min="1" max="100000" step="1" required
      value={quantity} onChange={event => setQuantity(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} /></label>
    <button type="button" className="primary-button" onClick={add}>Agregar cantidad</button>
    <small>Enter en búsqueda → producto → cantidad → Enter para agregar. Los combos se configuran en su tarjeta.</small>
  </section>;
});

export default OrderQuickProductEntry;
