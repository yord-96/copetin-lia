export const PETTY_EXPENSE_CATEGORIES = [
  { id: 'varios', label: 'Varios', className: 'misc', aliases: ['varios', 'otro', 'otros', 'misc'] },
  { id: 'servicios_basicos', label: 'Servicios Basicos', className: 'services', aliases: ['servicio', 'luz', 'agua', 'internet'] },
  { id: 'alimentacion', label: 'Alimentacion', className: 'food', aliases: ['almuerzo', 'comida', 'refrigerio'] },
  { id: 'taxis_pasajes', label: 'Taxis/Pasajes', className: 'mobility', aliases: ['taxi', 'pasaje', 'movilidad', 'transporte'] },
  { id: 'mante_camiones', label: 'Mante. Camiones', className: 'maintenance', aliases: ['mante', 'camion', 'reparacion', 'mantenimiento'] },
  { id: 'compras', label: 'Compras', className: 'purchase', aliases: ['compra'] },
  { id: 'anticipo_sueldos', label: 'Anticipo Sueldos', className: 'advance', aliases: ['adelanto', 'anticipo'] },
  { id: 'mate_limpieza', label: 'Mate. Limpieza', className: 'cleaning', aliases: ['limpieza', 'detergente'] },
  { id: 'intereses', label: 'Intereses', className: 'interest', aliases: ['interes'] },
  { id: 'eess_s_monica', label: 'EESS S. MONICA', className: 'fuel', aliases: ['eess', 'monica', 'combustible', 'gasolina'] },
  { id: 'sueldos', label: 'Sueldos', className: 'payroll', aliases: ['sueldo', 'salario'] },
];
const key = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
export function getPettyExpenseCategories(customCategories = []) {
  return [...new Map([...PETTY_EXPENSE_CATEGORIES, ...customCategories].map(row => [row.id, row])).values()];
}
export function renamePettyExpenseCategory(customCategories, id, rawLabel) {
  const categories = Array.isArray(customCategories) ? customCategories : [];
  const all = getPettyExpenseCategories(categories);
  const previous = all.find(row => row.id === id);
  const label = String(rawLabel ?? '').trim().replace(/\s+/g, ' ');
  if (!previous) throw new Error('La categoría ya no existe.');
  if (!key(label) || label.length > 80) throw new Error('Escribe una categoría de entre 1 y 80 caracteres.');
  if (all.some(row => row.id !== id && key(row.label) === key(label))) throw new Error('Ya existe una categoría con ese nombre.');
  const category = { ...previous, label, aliases: [...new Set([...(previous.aliases ?? []), previous.label])] };
  return { category, categories: [...categories.filter(row => row.id !== id), category] };
}
export function addPettyExpenseCategory(customCategories, rawLabel) {
  const label = String(rawLabel ?? '').trim().replace(/\s+/g, ' ');
  if (!key(label) || label.length > 80) throw new Error('Escribe una categoría de entre 1 y 80 caracteres.');
  const categories = Array.isArray(customCategories) ? customCategories : [];
  const existing = getPettyExpenseCategories(categories).find(row => key(row.label) === key(label));
  if (existing) return { category: existing, categories, created: false };
  const id = `petty_custom_${key(label)}`;
  const category = { id, label, className: id, aliases: [] };
  return { category, categories: [...categories, category], created: true };
}

// Resolve old labels and current IDs once for tables, forms, filters and reports.
export function resolvePettyExpenseCategory(movement, customCategories = []) {
  const categories = getPettyExpenseCategories(customCategories);
  const raw = String(movement?.category ?? '').trim();
  const normalized = key(raw);
  const exact = categories.find(row => [row.id, row.label, ...(row.aliases ?? [])].some(value => key(value) === normalized));
  if (normalized && exact) return exact;
  // An advance is more specific than salary. Match the stored category before the description.
  const ordered = [...categories].sort((a, b) => Number(b.id === 'anticipo_sueldos') - Number(a.id === 'anticipo_sueldos'));
  const match = text => ordered.find(row => !row.id.startsWith('petty_custom_') && [row.id, ...(row.aliases ?? [])].some(alias => text.includes(key(alias))));
  const found = normalized && match(normalized) || match(key(movement?.description));
  if (found) return found;
  if (normalized.includes('proveedor') || normalized.includes('supplier')) return { id: 'pago_proveedor', label: 'Proveedor', className: 'supplier', aliases: [] };
  return { id: raw || 'varios', label: raw || 'Varios', className: raw ? 'other' : 'misc', aliases: [] };
}
export function matchesPettyExpenseCategory(row, filter, customCategories = []) {
  if (!filter || filter === 'all') return true;
  const category = resolvePettyExpenseCategory(row, customCategories);
  return [category.id, category.className, category.label].some(value => key(value) === key(filter));
}
export function matchesPettyMovementQuery(row, query, customCategories = []) {
  const text = key([row.description, row.receipt, row.receiptCode, row.responsible, row.beneficiaryName, row.registeredByName, row.createdByName, row.userName, row.createdBy, row.category, resolvePettyExpenseCategory(row, customCategories).label, row.notes, row.personName, row.supplierName, row.loanCode, row.paymentAccount, row.contractCode, row.orderCode, row.linkedOrderCode, row.customerLabel, row.referenceLabel, row.bank].filter(Boolean).join(' '));
  return key(query).split('_').filter(Boolean).every(token => text.includes(token));
}
