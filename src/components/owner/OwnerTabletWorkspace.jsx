import { useState } from 'react';
import { CalendarDays, Users, ClipboardList, Armchair, Fingerprint, Truck, Boxes, ChartNoAxesCombined, Wallet, Settings, UserRoundCog, Home, LogOut, ChevronRight } from 'lucide-react';
import { operationTabs, configTabs } from '../../utils/navigationItems.js';
import { canAccessTab } from '../../utils/permissions.js';
import OwnerAttendanceGallery from './OwnerAttendanceGallery';
import './owner-tablet.css';

const icons = { resumen: ChartNoAxesCombined, caja: CalendarDays, items: Users, alquiler: ClipboardList, disponibilidad: Armchair, asistencia: Fingerprint, proveedores: Truck, personal: Users, inventario: Boxes, devolucion: Truck, recibos: ClipboardList, contabilidad: Wallet, usuarios: UserRoundCog, categorias: Settings };
const hints = { resumen: 'Un vistazo al negocio', caja: 'Ver eventos y fechas', items: 'Consultar clientes', alquiler: 'Revisar contratos', disponibilidad: 'Consultar productos', asistencia: 'Ver entradas y salidas', proveedores: 'Consultar proveedores' };
const sections = [...operationTabs, ...configTabs];

export default function OwnerTabletWorkspace({ currentUser, onNavigate, onLogout, isNavigating, children }) {
  const [view, setView] = useState('home');
  const [group, setGroup] = useState(null);
  const allowed = sections.filter(section => canAccessTab(currentUser, section.id));
  const home = () => { setView('home'); setGroup(null); window.scrollTo({ top: 0 }); };
  const open = section => {
    if (section.children) { setGroup(section); return; }
    const target = section.targetId || section.id;
    if (!canAccessTab(currentUser, target)) return;
    setView(section.id); setGroup(null); onNavigate(target); window.scrollTo({ top: 0 });
  };
  return <div className="lia-tablet">
    <header className="lia-header"><div className="lia-brand"><img src="/imagenes/logo_el_copetin_redisenado.png" alt="El Copetín" /><span>Espacio de Lía</span></div><div className="lia-header-actions">{view !== 'home' || group ? <button type="button" onClick={home}><Home size={21} />Inicio</button> : null}<button type="button" onClick={onLogout}><LogOut size={20} />Salir</button></div></header>
    <main className={`lia-main ${view !== 'home' && view !== 'asistencia' ? 'lia-module' : ''}`}>
      {view === 'home' ? <><div className="lia-page-heading"><div><p className="lia-eyebrow">El Copetín</p><h1>{group ? group.label : 'Hola, Lía'}</h1><p>{group ? 'Elige qué quieres consultar.' : '¿Qué quieres revisar hoy?'}</p></div></div><nav className="lia-menu" aria-label="Menú principal">{(group ? group.children.filter(section => canAccessTab(currentUser, section.targetId || section.id)) : allowed).map(section => {
        const Icon = icons[group?.id || section.id] || ClipboardList;
        return <button type="button" className={`lia-menu-tile lia-tile-${group?.id || section.id}`} key={section.id} onClick={() => open(section)}><span className="lia-menu-icon"><Icon size={31} strokeWidth={1.7} /></span><span className="lia-menu-label"><strong>{section.id === 'resumen' ? 'Resumen' : section.label}</strong><small>{hints[section.id] || 'Ver información'}</small></span><ChevronRight size={21} /></button>;
      })}</nav></> : isNavigating ? <p className="lia-loading" role="status">Abriendo…</p> : view === 'asistencia' ? <OwnerAttendanceGallery actorId={currentUser.id} /> : children}
    </main>
  </div>;
}
