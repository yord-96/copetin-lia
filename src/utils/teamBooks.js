import { resolveInventoryArea } from './inventoryArea.js';

export const teams = { manteleria:'Mantelería', cristaleria:'Cristalería', mobiliario:'Mobiliario', gasas:'Gasas', cojines:'Cojines' };
export const teamRoles = Object.fromEntries(Object.entries(teams).map(([id,label]) => ['equipo_'+id, {
  label:'Equipo · '+label, description:'Libros de alistamiento, entrega y recojo de '+label+'.',
  defaultTab:'libros', allowedTabs:['libros'],
}]));
export function areasFor(user) {
  const roles = user?.roleIds ?? [user?.roleId];
  return Object.keys(teams).filter(id => roles.includes('equipo_'+id));
}
const clean = text => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
export function itemTeam(item) {
  const category=clean(item.category).trim();
  if (/^cojin(es)?$/.test(category)) return 'cojines';
  if (/^gasas?$/.test(category)) return 'gasas';
  if (/^(cristaleria|vasos varios|jarras|plaquets vidrio)$/.test(category)) return 'cristaleria';
  if (/^(manteleria|licras|faldones|cobertores|muletones|capuchon|servilletas|sobre mantel|monas|caminitos|cortinas|cancan)$/.test(category)) return 'manteleria';
  const text = clean([item.category,item.name,item.itemName].join(' '));
  if (/\bcojin(es)?\b/.test(text)) return 'cojines';
  if (/\bgasas?\b/.test(text)) return 'gasas';
  if (/\b(cristaleria|copas?|vasos?|champaneras?|jarras?)\b/.test(text)) return 'cristaleria';
  const area=resolveInventoryArea(item);
  if (area==='manteleria') return area;
  if (area==='mobiliario' && (clean(item.inventoryArea)==='mobiliario'
      || /\b(mobiliario|mesas?|sillas?|modulos?|tarimas?|lounge|sombrillas?|calentadores?|panel(es)?|toldos?|pedestales?|tripodes?|tapices|lonas?)\b/.test(text))) return area;
  return '';
}
export function weekOf(day) {
  const date = new Date(day+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay()+6)%7);
  const start = date.toISOString().slice(0,10);
  date.setUTCDate(date.getUTCDate()+6);
  return [start,date.toISOString().slice(0,10)];
}
export const stages = ['Alistar','Entregar','Recojo','Devueltos'];
