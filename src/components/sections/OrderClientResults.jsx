import { useLayoutEffect, useRef } from 'react';
import { Check, ChevronRight, Phone, UserPlus } from 'lucide-react';

const palette = ['#147765', '#7552aa', '#29659b', '#506b88', '#996029'];
const initials = name => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();

export default function OrderClientResults({ clients, selectedId, activeIndex, query, onSelect, onNew, onActivate }) {
  const list = useRef(null);
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.children[activeIndex];
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    if (rect.top < bounds.top) box.scrollTop += rect.top - bounds.top;
    else if (rect.bottom > bounds.bottom) box.scrollTop += rect.bottom - bounds.bottom;
  }, [activeIndex, clients]);

  return <div className="studio-matches">
    <div className="match-tools">
      <strong>{query.trim() ? 'Coincidencias' : 'Clientes registrados'}</strong>
      <button type="button" className="orders-client-search-new" onClick={onNew} title="Limpiar y registrar manualmente">
        <UserPlus size={18} /> Cliente nuevo
      </button>
    </div>
    <div id="orders-client-search-results" role="listbox" aria-label="Clientes" ref={list}>
      {clients.map((client, index) => {
        const name = client.name?.trim() || client.companyName || 'Sin nombre';
        const company = client.companyName?.trim();
        const ci = client.nitCi || client.customerCi;
        const phone = client.whatsapp || client.phone;
        const selected = selectedId === client.id;
        const details = [ci && 'CI ' + ci, company && company.toUpperCase() !== name.toUpperCase() && company].filter(Boolean);
        return <button type="button" role="option" key={client.id} tabIndex={-1}
          id={'orders-client-option-' + client.id} aria-selected={selected}
          className={index === activeIndex ? 'is-current' : ''}
          onMouseMove={() => index !== activeIndex && onActivate(index)} onClick={() => onSelect(client.id)}>
          <b aria-hidden="true" style={{backgroundColor: palette[index % palette.length]}}>{initials(name)}</b>
          <span className="match-info">
            <strong>{name.toLocaleLowerCase('es')}</strong>
            {details.length > 0 && <small>{details.join(' · ')}</small>}
            {client.isBlacklisted && <em>No atender</em>}
          </span>
          {phone && <span className="match-phone"><Phone size={16} />{phone}</span>}
          {selected ? <Check aria-label="Seleccionado" /> : <ChevronRight aria-hidden="true" />}
        </button>;
      })}
    </div>
    {!clients.length && <p role="status">Sin coincidencias. Prueba con otro nombre, CI o teléfono.</p>}
  </div>;
}
