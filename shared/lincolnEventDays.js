import { lincolnBaseDiscount } from './lincolnDiscount.js';
const number = value => Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0);
const money = value => Math.round(number(value) * 100) / 100;
export const lincolnEventDayFields = ['eventDate','startTime','durationHours','roomId','roomName','guestCount',
  'packageId','packageName','packageVariantId','packageVariantName','packageVariants','pricingGroups','packageSnapshot',
  'pricePerPersonBs','services','extras','discountMode','discountAmountBs','discountPercent'];
export const captureLincolnEventDay = (draft, id) => ({ id,
  ...Object.fromEntries(lincolnEventDayFields.filter(key => draft[key] !== undefined).map(key => [key, structuredClone(draft[key])])),
});
export const lincolnEventDays = record => {
  const days = record?.eventDays ?? record?.contractDocumentSnapshot?.eventDays;
  return Array.isArray(days) ? days : [];
};
export const syncLincolnEventDay = (current, update, activeIndex) => {
  const next = typeof update === 'function' ? update(current) : update;
  if (next.contractType === 'organizer' || !current.eventDays?.length) return next;
  return { ...next, eventDays: current.eventDays.map((day, index) => index === activeIndex ? captureLincolnEventDay(next, day.id) : day) };
};
export const lincolnPackageDayTotals = draft => {
  const groups = (draft.pricingGroups ?? []).filter(group => group.selected !== false && number(group.guestCount) > 0);
  const guestCount = groups.reduce((sum, group) => sum + number(group.guestCount), 0) || number(draft.guestCount);
  const baseBs = money(groups.length ? groups.reduce((sum, group) => sum + number(group.guestCount) * number(group.pricePerPersonBs), 0) : guestCount * number(draft.pricePerPersonBs));
  const extrasBs = money((draft.extras ?? []).filter(line => line.selected).reduce((sum, line) => {
    const ids = Array.isArray(line.variantIds) ? line.variantIds.map(String) : [];
    const guests = ids.length ? groups.filter(group => ids.includes(String(group.variantId))).reduce((sum, group) => sum + number(group.guestCount), 0) : guestCount;
    return sum + number(line.unitCostBs) * number(line.quantity ?? 1) * (line.costMode === 'per_person' ? guests : 1);
  }, 0));
  const { discountBs } = lincolnBaseDiscount(draft, baseBs);
  return { baseBs, extrasBs, discountBs, grossBs: money(baseBs + extrasBs), totalBs: money(baseBs + extrasBs - discountBs), guestCount };
};
export const lincolnMultiDayTotals = draft => {
  const days = lincolnEventDays(draft).map(lincolnPackageDayTotals);
  const totals = Object.fromEntries(['baseBs','extrasBs','discountBs','grossBs','totalBs'].map(key => [key,money(days.reduce((sum, day) => sum + day[key], 0))]));
  const balanceBs = money(Math.max(0, totals.totalBs - number(draft.advanceBs)));
  const guaranteePendingBs = draft.guaranteeStatus === 'paid' ? 0 : number(draft.guaranteeBs);
  return { ...totals, guestCount: Math.max(0,...days.map(day => day.guestCount)), balanceBs, guaranteePendingBs, totalPendingBs: money(balanceBs + guaranteePendingBs) };
};
export const validateLincolnEventDays = (days, rooms = []) => {
  const occupied = new Set(), ids = new Set();
  if (!Array.isArray(days) || !days.length || days.length > 30) return 'Indica entre 1 y 30 fechas para el evento.';
  for (const [index, day] of days.entries()) {
    const prefix = `Día ${index + 1}: `;
    if (!day || typeof day !== 'object') return prefix + 'configuración inválida.';
    const date = String(day.eventDate || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) return prefix + 'selecciona una fecha válida.';
    if (!day.roomId || !rooms.some(room => String(room.id) === String(day.roomId))) return prefix + 'selecciona un salón.';
    if (!Number.isFinite(Number(day.durationHours)) || Number(day.durationHours) <= 0) return prefix + 'la duración debe ser mayor a cero.';
    if (day.startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(day.startTime)) return prefix + 'revisa la hora de inicio.';
    if (!day.packageId) return prefix + 'selecciona un paquete.';
    if (!Array.isArray(day.pricingGroups) || day.pricingGroups.some(group => !group || typeof group !== 'object') || !day.pricingGroups.some(group => group.selected !== false && Number(group.guestCount) > 0)) return prefix + 'indica los invitados de cada nivel.';
    for (const group of day.pricingGroups.filter(group => group.selected !== false)) {
      if (!Number.isInteger(Number(group.guestCount)) || Number(group.guestCount) < 0 || !Number.isFinite(Number(group.pricePerPersonBs)) || Number(group.pricePerPersonBs) < 0) return prefix + 'revisa invitados y precios.';
    }
    if (!Array.isArray(day.extras ?? []) || (day.extras ?? []).some(line => !line || typeof line !== 'object' || line.selected && (!String(line.description || '').trim() || !Number.isFinite(Number(line.quantity ?? 1)) || Number(line.quantity ?? 1) <= 0 || !Number.isFinite(Number(line.unitCostBs)) || Number(line.unitCostBs) < 0))) return prefix + 'revisa descripción, cantidad y precio de los extras.';
    if (['discountPercent','discountAmountBs'].some(key => day[key] != null && (!Number.isFinite(Number(day[key])) || Number(day[key]) < 0)) || Number(day.discountPercent) > 100) return prefix + 'revisa el descuento.';
    const key = `${date}:${day.roomId}`;
    if (occupied.has(key)) return prefix + 'el salón y la fecha ya están incluidos.';
    if (!day.id || ids.has(String(day.id))) return prefix + 'identificador de fecha inválido.';
    occupied.add(key); ids.add(String(day.id));
  }
  return '';
};
