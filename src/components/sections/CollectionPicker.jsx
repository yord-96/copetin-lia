import { useEffect, useRef, useState } from 'react';
import { collectionMoney } from '../../utils/collectionReport.js';

export default function CollectionPicker({groups,onClose,onPreview}) {
  const dialog = useRef(null);
  const [selected,setSelected] = useState([]);
  const chosen = groups.filter(g=>selected.includes(g.key));
  useEffect(()=>{dialog.current.showModal();},[]);
  return <dialog ref={dialog} className="collection-picker" aria-label="Reporte de cobro" onCancel={onClose}>
    <h2>Reporte de cobro</h2>
    <p>Marca solo las fichas que corresponden al mismo cliente.</p>
    <div className="collection-options">
      {groups.map(g=><label key={g.key}>
        <input type="checkbox" checked={selected.includes(g.key)} onChange={e=>setSelected(e.target.checked
          ? [...selected,g.key] : selected.filter(key=>key!==g.key))}/>
        <span><b>{g.name}</b><small>{g.phone || 'Sin teléfono'} · N.º {g.lines.map(l=>l.code).join(', ')}</small></span>
        <b>{collectionMoney(g.total)}</b>
      </label>)}
    </div>
    <footer>
      <strong>Total {collectionMoney(chosen.reduce((sum,g)=>sum+g.total,0))}</strong>
      <button type="button" className="ghost-button" onClick={onClose}>Cancelar</button>
      <button type="button" className="primary-button" disabled={!chosen.length} onClick={()=>onPreview(chosen)}>Vista previa</button>
    </footer>
  </dialog>;
}
