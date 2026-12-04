import { useState } from 'react';
import { Home, LogOut } from 'lucide-react';
import { operationTabs, configTabs } from '../../utils/navigationItems.js';
import { canAccessTab } from '../../utils/permissions.js';
import OwnerAttendanceGallery from './OwnerAttendanceGallery';
import OwnerModuleIllustration from './OwnerModuleIllustration';
import OwnerAvatar from './OwnerAvatar';
import { getOwnerProfilePhoto } from '../../utils/ownerTablet.js';
import './owner-tablet.css';

const priority = ['asistencia', 'caja', 'alquiler', 'items', 'disponibilidad', 'inventario', 'recibos', 'proveedores', 'personal', 'devolucion', 'contabilidad', 'resumen', 'usuarios', 'categorias'];
const labels = { resumen: 'Resumen', alquiler: 'Órdenes de Servicio', caja: 'Calendario' };
const sections = [...operationTabs, ...configTabs];

export default function OwnerTabletWorkspace({ currentUser, onNavigate, onLogout, isNavigating, children }) {
  const [view, setView] = useState('home');
  const [group, setGroup] = useState(null);
  const allowed = sections.filter(section => canAccessTab(currentUser, section.id)).sort((a,b)=>priority.indexOf(a.id)-priority.indexOf(b.id));
  const home = () => { setView('home'); setGroup(null); window.scrollTo({ top: 0 }); };
  const open = section => {
    if (section.children) { setGroup(section); return; }
    const target = section.targetId || section.id;
    if (!canAccessTab(currentUser, target)) return;
    setView(section.id); setGroup(null); onNavigate(target); window.scrollTo({ top: 0 });
  };
  return <div className="lia-tablet">
    <header className="lia-header"><div className="lia-brand"><img src="/imagenes/logo_el_copetin_redisenado.png" alt="El Copetín" /><span>Espacio de Lía</span></div><div className="lia-header-actions"><button type="button" onClick={home}><Home size={22} />Inicio</button><button type="button" onClick={onLogout}><LogOut size={22} />Salir</button></div></header>
    <main className={`lia-main ${view !== 'home' && view !== 'asistencia' ? 'lia-module' : ''}`}>
      {view === 'home' ? <><div className="lia-home-hello"><div className="lia-welcome-avatar"><OwnerAvatar photoUrl={getOwnerProfilePhoto(currentUser)} name="Lía" loading="eager" /></div><div><h1>{group ? group.label : 'Hola, Lía'}</h1><p>{group ? 'Toca una opción' : '¿Qué quieres revisar hoy?'}</p></div><span className="lia-sunburst" aria-hidden="true"><i /><i /><i /></span></div><nav className="lia-menu" aria-label="Menú principal">{(group ? group.children.filter(section => canAccessTab(currentUser, section.targetId || section.id)) : allowed).map(section =>
        <button type="button" className={`lia-menu-tile lia-tile-${group?.id || section.id}`} key={section.id} onClick={() => open(section)}><OwnerModuleIllustration module={group?.id || section.id} /><strong>{labels[section.id] || section.label}</strong></button>
      )}</nav></> : isNavigating ? <p className="lia-loading" role="status">Abriendo…</p> : view === 'asistencia' ? <OwnerAttendanceGallery actorId={currentUser.id} onBack={home} /> : children}
    </main>
  </div>;
}
