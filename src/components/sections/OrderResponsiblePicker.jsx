import { UsersRound, Search, Plus, X, ArrowRightLeft } from 'lucide-react';
import { useMemo, useState } from 'react';

const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export default function OrderResponsiblePicker({ studio, options, selectedIds, currentUserId, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState(studio ? 'add' : 'replace');
  const selected = options.filter(person => selectedIds.includes(person.id));
  const visible = useMemo(() => options.filter(person => normalize(`${person.name} ${person.role}`).includes(normalize(query)))
    .slice().sort((a, b) => Number(selectedIds.includes(b.id)) - Number(selectedIds.includes(a.id))
      || Number(String(b.id) === currentUserId) - Number(String(a.id) === currentUserId)
      || a.name.localeCompare(b.name, 'es')), [options, query, selectedIds, currentUserId]);
  const choose = id => {
    if (mode === 'replace') { onChange([id]); setOpen(false); setQuery(''); }
    else onChange(selectedIds.includes(id) ? selectedIds.filter(value => value !== id) : [...selectedIds, id]);
  };
  if (studio) {
    const avatar = person => <i aria-hidden="true" style={{background: selectedIds.includes(person.id) ? '#dc5908' :
      ['#167361','#7653a8','#326895','#526785'][Array.from(person.name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 4]}}>
      {person.name.trim().split(/\s+/).slice(0,2).map(word => word[0]).join('')}</i>;
    return <section className="orders-fast-responsibles studio-team">
      <h4><UsersRound /> Responsables <em>{selected.length}</em></h4>
      <div className="studio-assigned">
        {selected.map(person => <button key={person.id} type="button" className="orders-responsible-chip"
          aria-label={`Quitar a ${person.name}`} onClick={() => onChange(selectedIds.filter(id => id !== person.id))}>
          {avatar(person)}<strong>{person.name.toLocaleLowerCase('es')}</strong>{String(person.id) === currentUserId && <em>Tú</em>}<X />
        </button>)}
        {!selected.length && <small>Selecciona un responsable para continuar.</small>}
      </div>
      <div className="studio-switch">
        <button type="button" aria-pressed={mode === 'replace'} onClick={() => setMode('replace')}>Reemplazar</button>
        <button type="button" aria-pressed={mode === 'add'} onClick={() => setMode('add')}>Agregar otro</button>
      </div>
      <label className="studio-find"><Search /><input type="search" aria-label="Buscar responsable" placeholder="Buscar por nombre o cargo"
        value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="studio-list">
        {visible.filter(person => !selectedIds.includes(person.id)).map(person =>
          <button key={person.id} type="button" onClick={() => { choose(person.id); setQuery(''); setMode('add'); }}>
            {avatar(person)}<span><strong>{person.name.toLocaleLowerCase('es')}</strong><small>{person.role}</small></span>
            {mode === 'replace' ? <ArrowRightLeft /> : <Plus />}
          </button>)}
        {!visible.some(person => !selectedIds.includes(person.id)) && <p>No hay más coincidencias.</p>}
      </div>
    </section>;
  }
  return <section className="orders-responsible-picker orders-fast-responsibles">
    <header><strong>Responsables del contrato</strong><span>{selected.length} seleccionado(s)</span></header>
    <div className="orders-responsible-selected" aria-label="Responsables seleccionados">
      {selected.map(person => <button key={person.id} type="button" className="orders-responsible-chip"
        aria-label={`Quitar a ${person.name}`} onClick={() => onChange(selectedIds.filter(id => id !== person.id))}>
        {person.name}{String(person.id) === currentUserId ? ' (tú)' : ''}<span aria-hidden="true">×</span>
      </button>)}
      {!selected.length && <span role="status">Selecciona al menos un responsable para continuar.</span>}
      <button type="button" className="ghost-button" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        {open ? 'Cerrar selector' : 'Cambiar / agregar'}</button>
    </div>
    {open && <div className="orders-responsible-search-panel">
      <div className="orders-responsible-mode" role="group" aria-label="Cómo asignar responsables">
        <button type="button" aria-pressed={mode === 'replace'} onClick={() => setMode('replace')}>Reemplazar responsable</button>
        <button type="button" aria-pressed={mode === 'add'} onClick={() => setMode('add')}>Agregar otro</button>
      </div>
      <label>Buscar responsable<input type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder="Escribe nombre o cargo…" /></label>
      <div className="orders-responsible-results" role="group" aria-label="Personas disponibles">
        {visible.map(person => <button type="button" key={person.id} aria-pressed={selectedIds.includes(person.id)}
          onClick={() => choose(person.id)}><span><strong>{person.name}{String(person.id) === currentUserId ? ' (tú)' : ''}</strong>
          <small>{person.role}</small></span><span aria-hidden="true">{selectedIds.includes(person.id) ? '✓' : '+'}</span></button>)}
        {!visible.length && <p role="status">No hay responsables con ese nombre.</p>}
      </div>
    </div>}
  </section>;
}
