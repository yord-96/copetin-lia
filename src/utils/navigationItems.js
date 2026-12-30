export const operationTabs = [
  { id: 'resumen', label: 'Dashboard', icon: 'dashboardPanel', hint: '' },
  { id: 'caja', label: 'Calendario', icon: 'calendar', hint: '' },
  { id: 'items', label: 'Clientes', icon: 'customerService', hint: '' },
  { id: 'alquiler', label: 'Ordenes de Servicio', icon: 'serviceChecklist', hint: '' },
  { id:'libros', label:'Mesa de trabajo', icon:'serviceChecklist', hint:'' },
  { id: 'disponibilidad', label: 'Disponibilidad', icon: 'availability', hint: '' },
  { id: 'asistencia', label: 'Asistencia', icon: 'attendance', hint: '' },
  { id: 'proveedores', label: 'Proveedores', icon: 'provider', hint: '' },
  { id: 'personal', label: 'Personal', icon: 'personnel', hint: '' },
  {
    id: 'inventario',
    label: 'Inventario',
    icon: 'inventoryWorker',
    hint: '',
    children: [
      { id: 'inventario_productos', label: 'Productos', targetId: 'inventario_productos' },
      { id: 'inventario_combos', label: 'Combos', targetId: 'inventario_combos' },
      { id: 'inventario_categorias', label: 'Categorias', targetId: 'inventario_categorias' },
      { id: 'inventario_movimientos', label: 'Movimientos', targetId: 'inventario_movimientos' },
      { id: 'inventario_mantenimiento', label: 'Daños y Faltantes', targetId: 'inventario_mantenimiento' },
      { id: 'inventario_prestamos', label: 'Préstamos de ítems', targetId: 'inventario_prestamos' },
      { id: 'inventario_ajustes', label: 'Ajustes de Stock', targetId: 'inventario_ajustes' },
    ],
  },
  {
    id: 'devolucion',
    label: 'Transporte',
    icon: 'truck',
    hint: '',
    children: [
      { id: 'transporte_planificador', label: 'Planificador', targetId: 'devolucion_planificador' },
      { id: 'transporte_entregas', label: 'Entregas', targetId: 'devolucion_entregas' },
      { id: 'transporte_recojos', label: 'Recojos', targetId: 'devolucion_recojos' },
      { id: 'transporte_flota', label: 'Flota y Choferes', targetId: 'devolucion_rutas' },
    ],
  },
  { id: 'recibos', label: 'Reportes', icon: 'analyticsReport', hint: '' },
  {
    id: 'contabilidad',
    label: 'Contabilidad',
    icon: 'cashRegister',
    hint: '',
    children: [
      { id: 'contabilidad_caja_grande', label: 'Caja Grande', targetId: 'contabilidad_caja_grande' },
      { id: 'contabilidad_caja_chica', label: 'Caja Chica Efectivo', targetId: 'contabilidad_caja_chica' },
      { id: 'contabilidad_caja_chica_digital', label: 'Caja Chica Digital', targetId: 'contabilidad_caja_chica_digital' },
    ],
  },
];

export const configTabs = [
  { id: 'usuarios', targetId: 'usuarios', label: 'Usuarios', icon: 'addUser' },
  { id: 'categorias', targetId: 'categorias', label: 'Ajustes', icon: 'settingsPanel' },
];

