import {pendingReturnItems} from '../../utils/returnAdditions.js';
import './returnAdditions.css';

export function PreviousReturn({rental}) {
  const lines = (rental.returnReport || []).filter(line => !line.deletedAt);
  if (!lines.length) return null;
  return <details>
    <summary>Devolución anterior · solo lectura ({lines.length} {lines.length === 1 ? 'línea' : 'líneas'})</summary>
    {lines.map((line,index) => <p key={index}>
      <b>{line.itemName || line.itemId}</b> · Volvió {line.returnedQty || 0} · Daño {line.damagedQty || 0} · Falta {line.missingQty || 0}
      {line.damageNote ? ' · ' + line.damageNote : ''}
    </p>)}
  </details>;
}

export default function ReturnAdditions({row, busy, onReview, formatDateTime}) {
  const pending = pendingReturnItems(row.rental);
  const alert = row.revisionAlert;
  return <aside className="movement-additions">
    <strong>{pending.length ? 'Añadidos después de la devolución' : 'Revisar cambios en el contrato'}</strong>
    {pending.length ? <>
      <ul>{pending.map(line => <li key={line.sourceLineIndex}>
        <b>+{line.quantity} · {line.itemName}</b>
        {line.changes.map((change,i) => <small key={i}>
          {change.inferred ? 'Última edición registrada' : '+' + change.quantity + ' por'} {change.changedByName || 'Usuario sin identificar'}
          {change.changedAt && ' · ' + formatDateTime(change.changedAt)}
        </small>)}
      </li>)}</ul>
      <PreviousReturn rental={row.rental}/>
      <button type="button" className="primary-button" disabled={busy || !alert.changedAt} onClick={()=>onReview(row,pending)}>Regularizar añadidos</button>
    </> : <small>{alert.changedByName || 'Usuario sin identificar'} {alert.changedAt && formatDateTime(alert.changedAt)} · {alert.message || 'Verifica el reporte antes de continuar.'}</small>}
  </aside>;
}
