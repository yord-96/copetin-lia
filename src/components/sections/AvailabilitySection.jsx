import { buildItemCommitmentsReport, commitmentDates } from '../../utils/itemCommitmentsReport.js';
import './AvailabilityCommitmentReport.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  MapPin,
  PackageCheck,
  PackageSearch,
  Printer,
  Search,
  ShieldCheck,
  Truck,
  UsersRound,
  X,
  XCircle,
} from 'lucide-react';
import { buildAvailabilityPeriod, getProjectedInventoryAvailability, toDateKey } from '../../utils/availability';
import { getInventoryAreaLabel, INVENTORY_AREAS, resolveInventoryArea } from '../../utils/inventoryArea';
import { getComboAvailabilityRows } from '../../utils/comboAvailability';
import ProductImage from '../common/ProductImage';
import { api } from '../../services/api';
import { buildAvailabilityReport } from '../../utils/availabilityReport.js';
import { buildDailyContractStockHtml } from '../../utils/dailyContractStockReport.js';

const unitPriceFormat = new Intl.NumberFormat('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const normalizeText = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const normalizeSearchText = (value) =>
  normalizeText(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const getSearchTokens = (value) => normalizeSearchText(value).split(' ').filter(Boolean);

const matchesSearchTokens = (value, searchValue) => {
  const tokens = getSearchTokens(searchValue);
  if (tokens.length === 0) return true;
  const haystack = normalizeSearchText(value);
  return tokens.every((token) => haystack.includes(token));
};

const pad2 = (value) => String(value).padStart(2, '0');

const dateKeyFromParts = (year, month, day) => `${year}-${pad2(month)}-${pad2(day)}`;

const todayKey = () => toDateKey(new Date());

const monthLabel = (date) =>
  date.toLocaleDateString('es-BO', { month: 'long', year: 'numeric' }).replace(/^./, (letter) => letter.toUpperCase());

const getMonthGrid = (referenceDate) => {
  const year = referenceDate.getFullYear();
  const month = referenceDate.getMonth();
  const firstDay = new Date(year, month, 1, 12);
  const lastDay = new Date(year, month + 1, 0, 12);
  const mondayIndex = (firstDay.getDay() + 6) % 7;
  const cells = [];

  for (let offset = mondayIndex; offset > 0; offset -= 1) {
    const date = new Date(year, month, 1 - offset, 12);
    cells.push({
      date,
      key: dateKeyFromParts(date.getFullYear(), date.getMonth() + 1, date.getDate()),
      inMonth: false,
    });
  }

  for (let day = 1; day <= lastDay.getDate(); day += 1) {
    const date = new Date(year, month, day, 12);
    cells.push({ date, key: dateKeyFromParts(year, month + 1, day), inMonth: true });
  }

  while (cells.length % 7 !== 0 || cells.length < 42) {
    const previous = cells[cells.length - 1].date;
    const date = new Date(previous.getFullYear(), previous.getMonth(), previous.getDate() + 1, 12);
    cells.push({
      date,
      key: dateKeyFromParts(date.getFullYear(), date.getMonth() + 1, date.getDate()),
      inMonth: false,
    });
  }

  return cells;
};

const lineSupplierQuantity = (line) => Math.max(0, Math.trunc(Number(line?.supplierBackedQty ?? 0)));
const RESULT_BATCH_SIZE = 30;

const recordPeriod = (record = {}) =>
  buildAvailabilityPeriod({
    deliveryDate: record.deliveryDate || record.rentalDate || record.eventDate || record.createdAt,
    deliveryWindowStart: record.deliveryWindowStart || record.eventTime || '00:00',
    pickupDate: record.pickupDate || record.dueDate || record.validUntil || record.eventDate || record.deliveryDate,
    pickupWindowEnd: record.pickupWindowEnd || record.dueTime || record.eventTime || '23:59',
  });

const periodsOverlap = (left, right) =>
  Number.isFinite(left?.start)
  && Number.isFinite(left?.end)
  && Number.isFinite(right?.start)
  && Number.isFinite(right?.end)
  && left.start < right.end
  && left.end > right.start;

const getRecordLocation = (record = {}, clientById = new Map()) => {
  const client = clientById.get(String(record.clientId ?? ''));
  return (
    record.eventAddress
    || record.deliveryAddress
    || record.serviceAddress
    || record.address
    || record.destination
    || client?.address
    || record.city
    || client?.city
    || 'Sin ubicación registrada'
  );
};

const getStatusMeta = (row) => {
  if (!row.stockControlled) return { key: 'uncontrolled', label: 'Sin control', tone: 'neutral' };
  if (row.projectedAvailable <= 0) return { key: 'empty', label: 'Agotado', tone: 'danger' };
  const ratio = row.totalStock > 0 ? row.projectedAvailable / row.totalStock : 0;
  if (ratio <= 0.25) return { key: 'limited', label: 'Limitado', tone: 'warning' };
  return { key: 'available', label: 'Disponible', tone: 'success' };
};

const formatTimeRange = (record) => {
  const start = record?.deliveryWindowStart || record?.eventTime || '00:00';
  const end = record?.pickupWindowEnd || record?.dueTime || record?.eventTime || '23:59';
  return `${start} - ${end}`;
};

function DeferredAvailabilityImage({ item, alt, fallback }) {
  const anchorRef = useRef(null);
  const [shouldLoad, setShouldLoad] = useState(() => typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (shouldLoad) return undefined;
    const anchor = anchorRef.current;
    if (!anchor) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setShouldLoad(true);
      observer.disconnect();
    }, { rootMargin: '180px 0px' });
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [shouldLoad]);

  return (
    <span ref={anchorRef} className="availability-deferred-image">
      {shouldLoad ? <ProductImage item={item} alt={alt} fallback={fallback} /> : fallback}
    </span>
  );
}

function AvailabilitySection({
  items = [],
  combos = [],
  contracts = [],
  rentals = [],
  quotes = [],
  clients = [],
  categories = [],
  moduleLoading = false,
  formatDate,
  onOpenImage,
}) {
  const initialDate = todayKey();
  const [mode, setMode] = useState('date');
  const [dateFrom, setDateFrom] = useState(initialDate);
  const [dateTo, setDateTo] = useState(initialDate);
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [areaFilter, setAreaFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [visibleResultCount, setVisibleResultCount] = useState(RESULT_BATCH_SIZE);
  const [calendarDate, setCalendarDate] = useState(() => new Date());
  const [selectedCalendarDate, setSelectedCalendarDate] = useState(initialDate);
  const [selectedCommitmentRow, setSelectedCommitmentRow] = useState(null);
  const [reportPreview, setReportPreview] = useState(null);
  const [contractReportDate, setContractReportDate] = useState(initialDate);
  const reportController = useRef(null);
  const reportUrl = useRef('');
  const reportFrame = useRef(null);
  useEffect(() => () => {
    reportController.current?.abort();
    if (reportUrl.current) URL.revokeObjectURL(reportUrl.current);
  }, []);

  const closeReport = () => {
    reportController.current?.abort();
    if (reportUrl.current) URL.revokeObjectURL(reportUrl.current);
    reportUrl.current = '';
    setReportPreview(null);
  };

  const clientById = useMemo(
    () => new Map((Array.isArray(clients) ? clients : []).map((client) => [String(client.id), client])),
    [clients],
  );
  const contractById = useMemo(
    () => new Map((Array.isArray(contracts) ? contracts : []).map((record) => [String(record.id), record])),
    [contracts],
  );
  const rentalById = useMemo(
    () => new Map((Array.isArray(rentals) ? rentals : []).map((record) => [String(record.id), record])),
    [rentals],
  );
  const quoteById = useMemo(
    () => new Map((Array.isArray(quotes) ? quotes : []).map((record) => [String(record.id), record])),
    [quotes],
  );

  const period = useMemo(
    () => buildAvailabilityPeriod({
      deliveryDate: dateFrom,
      deliveryWindowStart: '00:00',
      pickupDate: dateTo || dateFrom,
      pickupWindowEnd: '23:59',
    }),
    [dateFrom, dateTo],
  );

  const availability = useMemo(
    () => getProjectedInventoryAvailability({ includeUncontrolled: true, items, rentals, contracts, quotes, period }),
    [items, rentals, contracts, quotes, period],
  );

  const commitmentRecords = useMemo(() => {
    const records = [];
    const linkedContractByRental = new Map();
    const linkedContractByOrder = new Map();
    contracts.forEach((contract) => {
      if (contract?.rentalId) linkedContractByRental.set(String(contract.rentalId), contract);
      if (contract?.orderCode) linkedContractByOrder.set(String(contract.orderCode), contract);
    });

    rentals.forEach((rental) => {
      if (!rental || rental.deletedAt || ['returned', 'cancelled'].includes(String(rental.status))) return;
      const linked = linkedContractByRental.get(String(rental.id)) || linkedContractByOrder.get(String(rental.orderCode));
      records.push({
        ...rental,
        sourceType: 'orden',
        sourceTone: 'confirmed',
        contractCode: linked?.contractCode || rental.contractCode || '',
        contractId: linked?.id || rental.contractId || '',
        eventType: linked?.eventType || rental.eventType || '',
        city: linked?.city || rental.city || '',
        address: linked?.address || rental.address || rental.eventAddress || '',
        period: recordPeriod({ ...rental, ...linked, rentalDate: rental.rentalDate, dueDate: rental.dueDate }),
      });
    });

    contracts.forEach((contract) => {
      if (!contract || contract.deletedAt || contract.rentalId || contract.orderCode) return;
      const status = String(contract.status ?? '').toLowerCase();
      if (!['aprobado', 'pendiente', 'borrador'].includes(status)) return;
      records.push({
        ...contract,
        sourceType: 'contrato',
        sourceTone: status === 'aprobado' ? 'confirmed' : 'tentative',
        period: recordPeriod(contract),
      });
    });

    quotes.forEach((quote) => {
      if (!quote || quote.deletedAt || quote.rentalId || quote.orderCode) return;
      const status = String(quote.status ?? '').toLowerCase();
      if (!['enviada', 'borrador'].includes(status)) return;
      records.push({ ...quote, sourceType: 'cotizacion', sourceTone: 'tentative', period: recordPeriod(quote) });
    });

    return records.filter((record) => periodsOverlap(record.period, period));
  }, [contracts, rentals, quotes, period]);

  const supplierByItem = useMemo(() => {
    const map = new Map();
    commitmentRecords.forEach((record) => {
      (Array.isArray(record.items) ? record.items : []).forEach((line) => {
        const itemId = String(line?.itemId ?? '').trim();
        const quantity = lineSupplierQuantity(line);
        if (!itemId || quantity <= 0) return;
        map.set(itemId, (map.get(itemId) ?? 0) + quantity);
      });
    });
    return map;
  }, [commitmentRecords]);

  const comboRows = useMemo(() => getComboAvailabilityRows({ combos, items, availability }), [combos, items, availability]);

  const rows = useMemo(() => {
    return [...(Array.isArray(items) ? items : []), ...comboRows.map((row) => row.item)].map((item) => {
      const summary = (item.isCombo ? comboRows.find((row) => row.item.id === item.id) : availability.get(item.id)) || {
        itemId: item.id,
        itemName: item.name,
        stockControlled: false,
        totalStock: 0,
        currentAvailable: 0,
        hardReservedQty: 0,
        softReservedQty: 0,
        projectedAvailable: 0,
        projectedAfterSoftAvailable: 0,
        hardReservedQtyRecords: [],
        softReservedQtyRecords: [],
      };
      const area = resolveInventoryArea(item);
      const supplierQty = supplierByItem.get(String(item.id)) ?? 0;
      const occupiedPercent = summary.totalStock > 0
        ? Math.min(100, Math.round((summary.hardReservedQty / summary.totalStock) * 100))
        : 0;
      const row = {
        ...summary,
        item,
        area,
        supplierQty,
        occupiedPercent,
      };
      row.statusMeta = getStatusMeta(row);
      return row;
    });
  }, [items, availability, supplierByItem, comboRows]);

  const categoryOptions = useMemo(() => {
    const names = new Set();
    categories.forEach((category) => category?.name && names.add(category.name));
    rows.forEach((row) => row.item?.category && names.add(row.item.category));
    return [...names].sort((a, b) => a.localeCompare(b, 'es'));
  }, [categories, rows]);

  const filteredRows = useMemo(() => {
    return rows
      .filter((row) => {
        if (categoryFilter !== 'all' && row.item.category !== categoryFilter) return false;
        if (areaFilter !== 'all' && row.area !== areaFilter) return false;
        if (statusFilter !== 'all' && row.statusMeta.key !== statusFilter) return false;
        return matchesSearchTokens([
          row.item.name,
          row.item.sku,
          row.item.category,
          row.item.brand,
          row.item.itemColor,
          row.item.description,
          getInventoryAreaLabel(row.area),
        ].filter(Boolean).join(' '), query);
      })
      .sort((left, right) => {
        const rank = { empty: 0, limited: 1, available: 2, uncontrolled: 3 };
        const byStatus = (rank[left.statusMeta.key] ?? 9) - (rank[right.statusMeta.key] ?? 9);
        if (byStatus !== 0) return byStatus;
        return String(left.item.name).localeCompare(String(right.item.name), 'es');
      });
  }, [rows, query, categoryFilter, areaFilter, statusFilter]);


  const metrics = useMemo(() => {
    const products = rows.filter(row => !row.item.isCombo);
    const controlled = products.filter(row => row.stockControlled);
    return {
      products: controlled.length,
      reserved: products.reduce((sum, row) => sum + row.hardReservedQty, 0),
      available: controlled.reduce((sum, row) => sum + row.projectedAvailable, 0),
      limited: controlled.filter((row) => row.statusMeta.key === 'limited').length,
      empty: controlled.filter((row) => row.statusMeta.key === 'empty').length,
      tentative: products.reduce((sum, row) => sum + row.softReservedQty, 0),
    };
  }, [rows]);


  const resolveDetailRecord = useCallback((record) => {
    const source = record.type === 'orden'
      ? rentalById.get(String(record.id))
      : record.type === 'cotizacion'
        ? quoteById.get(String(record.id))
        : contractById.get(String(record.id));
    if (!source) return record;
    const linkedContract = source.contractId ? contractById.get(String(source.contractId)) : null;
    return { ...source, ...linkedContract, contractCode: linkedContract?.contractCode || source.contractCode || record.contractCode, quantity: record.quantity, type: record.type };
  }, [contractById, quoteById, rentalById]);

  const getItemCommitments = useCallback((row) => [
    ...(row.hardReservedQtyRecords || []).map((record) => ({ ...resolveDetailRecord(record), commitmentTone: 'confirmed' })),
    ...(row.softReservedQtyRecords || []).map((record) => ({ ...resolveDetailRecord(record), commitmentTone: 'tentative' })),
  ], [resolveDetailRecord]);

  const resultEntries = useMemo(() => filteredRows
    .map((row) => {
      const commitments = getItemCommitments(row);
      const record = commitments[0] ?? null;
      return {
        row,
        record,
        commitments,
        startDate: record?.deliveryDate || record?.rentalDate || record?.eventDate || record?.startDate || dateFrom,
        endDate: record?.pickupDate || record?.dueDate || record?.endDate || record?.deliveryDate || dateTo || dateFrom,
      };
    })
    .sort((left, right) => {
      const byDate = String(left.startDate || '').localeCompare(String(right.startDate || ''));
      if (byDate !== 0) return byDate;
      const leftCode = left.record?.contractCode || left.record?.orderCode || left.record?.quoteCode || '';
      const rightCode = right.record?.contractCode || right.record?.orderCode || right.record?.quoteCode || '';
      return String(leftCode).localeCompare(String(rightCode), 'es', { numeric: true });
    }), [dateFrom, dateTo, filteredRows, getItemCommitments]);
  const visibleResultEntries = useMemo(
    () => resultEntries.slice(0, visibleResultCount),
    [resultEntries, visibleResultCount],
  );
  const hiddenResultCount = Math.max(0, resultEntries.length - visibleResultEntries.length);
  const commitmentReportData = useRef(null);
  const generateReport = async (type = 'products') => {
    if (reportPreview?.loading || moduleLoading) return;
    const controller = new AbortController();
    reportController.current = controller;
    const kind = type === 'commitments' ? 'commitments' : type === 'contracts' ? 'contracts' : 'products';
    if (kind === 'commitments' && selectedCommitmentRow) {
      commitmentReportData.current = {itemName:selectedCommitmentRow.item.name,stockControlled:selectedCommitmentRow.stockControlled,stock:selectedCommitmentRow.totalStock,reserved:selectedCommitmentRow.hardReservedQty,available:selectedCommitmentRow.projectedAvailable,records:getItemCommitments(selectedCommitmentRow).map(record=>({...record,location:getRecordLocation(record,clientById)}))};
      setSelectedCommitmentRow(null);
    }
    if (kind === 'commitments' && !commitmentReportData.current) return;
    const fileName = kind === 'commitments' ? 'Inventario-comprometido.pdf' : kind === 'contracts' ? `Contratos-inventario-${contractReportDate}.pdf` : `Disponibilidad-${dateFrom}-${dateTo || dateFrom}.pdf`;
    const title = kind === 'commitments' ? `Inventario comprometido · ${commitmentReportData.current.itemName}` : kind === 'contracts' ? `Contratos e inventario del ${formatDate(contractReportDate)}` : `Disponibilidad del ${formatDate(dateFrom)} al ${formatDate(dateTo || dateFrom)}`;
    setReportPreview({ loading: true, title, fileName, kind });
    try {
      const html = kind === 'commitments' ? buildItemCommitmentsReport(commitmentReportData.current) : kind === 'contracts' ? buildDailyContractStockHtml(await api.reports.contractStockDay(contractReportDate)) : buildAvailabilityReport({ entries: resultEntries, dateFrom, dateTo, clients, filters: [
        query && `Búsqueda: ${query}`,
        categoryFilter !== 'all' && `Categoría: ${categoryFilter}`,
        areaFilter !== 'all' && `Área: ${getInventoryAreaLabel(areaFilter)}`,
        statusFilter !== 'all' && `Estado: ${({ available: 'Disponible', limited: 'Limitado', empty: 'Agotado', uncontrolled: 'Sin control' })[statusFilter]}`,
      ] });
      const blob = await api.reports.renderPdf({ html, fileName, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (reportUrl.current) URL.revokeObjectURL(reportUrl.current);
      reportUrl.current = URL.createObjectURL(blob);
      setReportPreview({ loading: false, title, fileName, kind, url: reportUrl.current });
    } catch (error) {
      if (!controller.signal.aborted) setReportPreview({ loading: false, title, fileName, kind, error: error.message || 'No se pudo generar el reporte.' });
    }
  };
  const selectedCommitments = useMemo(
    () => (selectedCommitmentRow ? getItemCommitments(selectedCommitmentRow) : []),
    [getItemCommitments, selectedCommitmentRow],
  );

  const calendarCells = useMemo(() => getMonthGrid(calendarDate), [calendarDate]);
  const calendarStats = useMemo(() => {
    // El calendario ejecuta 42 consultas de disponibilidad. No debemos pagar
    // ese costo mientras el usuario esta en la consulta por fecha.
    if (mode !== 'calendar') return new Map();
    const stats = new Map();
    calendarCells.forEach((cell) => {
      const dayPeriod = buildAvailabilityPeriod({
        deliveryDate: cell.key,
        deliveryWindowStart: '00:00',
        pickupDate: cell.key,
        pickupWindowEnd: '23:59',
      });
      const dayAvailability = getProjectedInventoryAvailability({ includeUncontrolled: true, items, rentals, contracts, quotes, period: dayPeriod });
      let committedProducts = 0;
      let committedUnits = 0;
      let limited = 0;
      let empty = 0;
      let tentative = 0;
      dayAvailability.forEach((summary) => {
        if (summary.hardReservedQty > 0) committedProducts += 1;
        committedUnits += summary.hardReservedQty;
        tentative += summary.softReservedQty;
        if (!summary.stockControlled) return;
        if (summary.projectedAvailable <= 0 && summary.hardReservedQty > 0) empty += 1;
        else if (summary.totalStock > 0 && summary.projectedAvailable / summary.totalStock <= 0.25) limited += 1;
      });
      stats.set(cell.key, { committedProducts, committedUnits, limited, empty, tentative });
    });
    return stats;
  }, [mode, calendarCells, items, rentals, contracts, quotes]);

  const selectedDayPeriod = useMemo(
    () => buildAvailabilityPeriod({
      deliveryDate: selectedCalendarDate,
      deliveryWindowStart: '00:00',
      pickupDate: selectedCalendarDate,
      pickupWindowEnd: '23:59',
    }),
    [selectedCalendarDate],
  );

  const selectedDayRows = useMemo(() => {
    if (mode !== 'calendar') return [];
    const dayAvailability = getProjectedInventoryAvailability({ includeUncontrolled: true, items, rentals, contracts, quotes, period: selectedDayPeriod });
    return items
      .map((item) => ({ item, summary: dayAvailability.get(item.id) }))
      .filter(({ summary }) => summary?.hardReservedQty > 0 || summary?.softReservedQty > 0)
      .sort((a, b) => (b.summary.hardReservedQty + b.summary.softReservedQty) - (a.summary.hardReservedQty + a.summary.softReservedQty));
  }, [mode, items, rentals, contracts, quotes, selectedDayPeriod]);

  const resetFilters = () => {
    setQuery('');
    setCategoryFilter('all');
    setAreaFilter('all');
    setStatusFilter('all');
    setVisibleResultCount(RESULT_BATCH_SIZE);
  };

  return (
    <section className="availability-view" aria-busy={moduleLoading}>
      <header className="availability-hero">
        <div>
          <span className="availability-kicker">CONTROL COMERCIAL DE STOCK</span>
          <h2>Disponibilidad de Inventario</h2>
          <p>Consulta cuánto inventario está libre, comprometido o pendiente antes de ofrecerlo a un cliente.</p>
        </div>
        <div className="availability-mode-switch" role="tablist" aria-label="Tipo de consulta">
          <button type="button" className={mode === 'date' ? 'active' : ''} onClick={() => setMode('date')}>
            <PackageSearch size={18} /> Consulta por fecha
          </button>
          <button type="button" className={mode === 'calendar' ? 'active' : ''} onClick={() => setMode('calendar')}>
            <CalendarDays size={18} /> Calendario mensual
          </button>
        </div>
      </header>

      {moduleLoading ? (
        <div className="availability-loading-banner" role="status">
          <span className="availability-loading-dot" />
          Actualizando inventario y compromisos...
        </div>
      ) : null}

      {mode === 'date' ? (
        <>
          <section className="availability-filter-card">
            <div className="availability-filter-heading"><div><span>Reporte por contratos</span><strong>Productos y stock comprometido por contrato en un día</strong></div></div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: '0.8rem' }}>
              <label><span>Día del reporte</span><input type="date" aria-label="Día del reporte por contratos" value={contractReportDate} onChange={event => setContractReportDate(event.target.value)} /></label>
              <button type="button" className="primary-button" disabled={!contractReportDate || moduleLoading || reportPreview?.loading} onClick={() => generateReport('contracts')}><Printer size={17} /> Imprimir por contratos</button>
              <small>Incluye todos los productos del día, sus cantidades propias y subalquiladoras. No aplica la búsqueda de abajo.</small>
            </div>
          </section>
          <section className="availability-filter-card">
            <div className="availability-filter-heading">
              <div>
                <span>Rango de consulta</span>
                <strong>Consulta el inventario comprometido entre dos fechas completas</strong>
              </div>
              <button type="button" className="availability-reset" onClick={resetFilters}>Limpiar filtros</button>
            </div>
            <div className="availability-date-grid">
              <label>
                <span>Desde</span>
                <input type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); if (!dateTo || event.target.value > dateTo) setDateTo(event.target.value); setVisibleResultCount(RESULT_BATCH_SIZE); }} />
              </label>
              <label>
                <span>Hasta</span>
                <input type="date" value={dateTo} min={dateFrom} onChange={(event) => { setDateTo(event.target.value); setVisibleResultCount(RESULT_BATCH_SIZE); }} />
              </label>
              <p className="availability-full-day-note">
                La consulta toma el primer día desde las 00:00 y el último día hasta las 23:59.
              </p>
            </div>
            <div className="availability-search-grid">
              <label className="availability-search-field">
                <Search size={18} />
                <input
                  type="search"
                  value={query}
                  placeholder="Buscar producto, SKU, categoría o color..."
                  onChange={(event) => { setQuery(event.target.value); setVisibleResultCount(RESULT_BATCH_SIZE); }}
                />
              </label>
              <select value={categoryFilter} onChange={(event) => { setCategoryFilter(event.target.value); setVisibleResultCount(RESULT_BATCH_SIZE); }}>
                <option value="all">Todas las categorías</option>
                {categoryOptions.map((category) => <option key={category} value={category}>{category}</option>)}
              </select>
              <select value={areaFilter} onChange={(event) => { setAreaFilter(event.target.value); setVisibleResultCount(RESULT_BATCH_SIZE); }}>
                <option value="all">Todas las áreas</option>
                {INVENTORY_AREAS.map((area) => <option key={area.id} value={area.id}>{area.label}</option>)}
              </select>
              <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setVisibleResultCount(RESULT_BATCH_SIZE); }}>
                <option value="all">Todos los estados</option>
                <option value="available">Disponible</option>
                <option value="limited">Limitado</option>
                <option value="empty">Agotado</option>
                <option value="uncontrolled">Sin control de stock</option>
              </select>
            </div>
          </section>

          <section className="availability-kpi-grid">
            <article><span className="availability-kpi-icon blue"><PackageCheck /></span><small>Productos con stock</small><strong>{metrics.products.toLocaleString('es-BO')}</strong></article>
            <article><span className="availability-kpi-icon orange"><Truck /></span><small>Unidades comprometidas</small><strong>{metrics.reserved.toLocaleString('es-BO')}</strong></article>
            <article><span className="availability-kpi-icon green"><ShieldCheck /></span><small>Unidades disponibles</small><strong>{metrics.available.toLocaleString('es-BO')}</strong></article>
            <article><span className="availability-kpi-icon amber"><AlertTriangle /></span><small>Disponibilidad limitada</small><strong>{metrics.limited.toLocaleString('es-BO')}</strong></article>
            <article><span className="availability-kpi-icon red"><XCircle /></span><small>Sin disponibilidad</small><strong>{metrics.empty.toLocaleString('es-BO')}</strong></article>
            <article><span className="availability-kpi-icon violet"><Clock3 /></span><small>Reservas tentativas</small><strong>{metrics.tentative.toLocaleString('es-BO')}</strong></article>
          </section>

          <section className="availability-products-section">
            <header>
              <div>
                <span>RESULTADO DEL PERIODO</span>
                <h3>{resultEntries.length.toLocaleString('es-BO')} productos</h3>
                {hiddenResultCount > 0 ? (
                  <p>Mostrando {visibleResultEntries.length.toLocaleString('es-BO')} primero para mantener la vista fluida.</p>
                ) : null}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.7rem' }}>
                <small>{formatDate(dateFrom)} {dateTo !== dateFrom ? `al ${formatDate(dateTo)}` : ''}</small>
                <button type="button" className="primary-button" onClick={generateReport} disabled={moduleLoading || reportPreview?.loading || !resultEntries.length || !dateFrom || !dateTo || dateTo < dateFrom}>
                  <Printer size={17} /> {reportPreview?.loading ? 'Generando reporte...' : 'Imprimir reporte'}
                </button>
              </div>
            </header>

            <div className="availability-results-table">
              <table className="availability-results-grid">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th>Fecha / periodo</th>
                    <th>Contrato / orden</th>
                    <th>Cliente y evento</th>
                    <th>Lugar</th>
                    <th>Contratos</th>
                    <th>Stock</th>
                    <th>Alquilado</th>
                    <th>Disponible</th>
                    <th>Precio unitario</th>
                  </tr>
                </thead>
                <tbody>

              {visibleResultEntries.map(({ row, record, commitments, startDate, endDate }, index) => {
                const documentCode = record?.contractCode || record?.orderCode || record?.quoteCode || record?.code || 'SIN DOCUMENTO';
                const documentType = record?.type === 'cotizacion'
                  ? 'Cotización'
                  : record?.type === 'orden'
                    ? 'Orden'
                    : record
                      ? 'Contrato'
                      : 'Sin compromiso';
                const location = record ? getRecordLocation(record, clientById) : 'Sin compromiso registrado para este periodo';
                return (
                  <tr
                    key={`${row.item.id}-${documentCode}-${startDate}-${index}`}
                    className={`availability-result-row ${record?.commitmentTone || 'free'}`}
                  >
                    <td data-label="Producto">
                      <div className="availability-result-product">
                      <button
                        type="button"
                        className="availability-result-image"
                        onClick={() => {
                          const url = row.item.imageUrl || row.item.imageDataUrl || row.item.image;
                          if (url && onOpenImage) onOpenImage({ name: row.item.name, url });
                        }}
                      >
                        <DeferredAvailabilityImage item={row.item} alt={row.item.name} fallback={<span>{String(row.item.name || '?').slice(0, 2)}</span>} />
                      </button>
                        <div>
                        <small>{row.item.category || 'SIN CATEGORÍA'} · {getInventoryAreaLabel(row.area)}</small>
                        <strong>{row.item.name}</strong>
                        {!row.stockControlled && !row.item.isCombo && <small>Sin control de stock</small>}
                        {row.item.isCombo ? <small>Combo · Disponibilidad por componentes</small> : null}
                        <span>{row.item.sku || 'Sin SKU'}{row.item.itemColor ? ` · ${row.item.itemColor}` : ''}</span>
                        </div>
                      </div>
                    </td>

                    <td data-label="Fecha / periodo">
                      <div className="availability-result-period">
                      <strong>{formatDate(startDate)}</strong>
                      <span>{String(endDate) !== String(startDate) ? `hasta ${formatDate(endDate)}` : 'Mismo día'}</span>
                      {record ? <small>{formatTimeRange(record)}</small> : null}
                      </div>
                    </td>

                    <td data-label="Contrato / orden">
                      <div className="availability-result-document">
                      <small>{documentType}</small>
                      <strong>{documentCode}</strong>
                      {record?.orderCode && record?.contractCode ? <span>Orden {record.orderCode}</span> : null}
                      </div>
                    </td>

                    <td data-label="Cliente y evento">
                      <div className="availability-result-client">
                      <strong>{record?.customerName || 'Sin cliente'}</strong>
                      <span>{record?.eventType || 'Evento no especificado'}</span>
                      </div>
                    </td>

                    <td data-label="Lugar">
                      <div className="availability-result-location">
                      <strong>{location}</strong>
                      <span>{record?.city || 'Sin ciudad registrada'}</span>
                      </div>
                    </td>

                    <td data-label="Contratos">
                      <button
                        type="button"
                        className="availability-contracts-button"
                        disabled={commitments.length === 0}
                        onClick={() => setSelectedCommitmentRow(row)}
                      >
                        Contratos <b>{commitments.length}</b>
                      </button>
                    </td>

                    <td data-label="Stock">
                      <div className="availability-result-stock">
                        <strong>{row.stockControlled ? row.totalStock : '—'}</strong>
                      </div>
                    </td>

                    <td data-label="Alquilado">
                      <div className="availability-result-quantity">
                      <strong>{row.item.isCombo ? '—' : row.hardReservedQty}</strong>
                      </div>
                    </td>

                    <td data-label="Disponible">
                      <div className="availability-result-available">
                        <strong>{row.stockControlled ? row.projectedAvailable : '—'}</strong>
                      </div>
                    </td>
                    <td data-label="Precio unitario" className="availability-unit-price">
                      <strong>Bs {unitPriceFormat.format(Number(row.item.rentalPriceBs) || 0)}</strong>
                    </td>
                  </tr>
                );
                  })}
                </tbody>
              </table>
            </div>

            {resultEntries.length === 0 ? <div className="availability-no-results"><PackageSearch size={34} /><strong>No encontramos productos</strong><p>Cambia la búsqueda o los filtros seleccionados.</p></div> : null}
            {hiddenResultCount > 0 ? (
              <div className="availability-load-more">
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => setVisibleResultCount((current) => current + RESULT_BATCH_SIZE)}
                >
                  Ver {Math.min(RESULT_BATCH_SIZE, hiddenResultCount).toLocaleString('es-BO')} resultados mas
                </button>
                <span>Quedan {hiddenResultCount.toLocaleString('es-BO')} resultados.</span>
              </div>
            ) : null}

          </section>
        </>
      ) : (
        <section className="availability-calendar-layout">
          <div className="availability-calendar-card">
            <header>
              <button type="button" onClick={() => setCalendarDate((current) => new Date(current.getFullYear(), current.getMonth() - 1, 1))}><ChevronLeft /></button>
              <div><span>CALENDARIO DE OCUPACIÓN</span><h3>{monthLabel(calendarDate)}</h3></div>
              <button type="button" onClick={() => setCalendarDate((current) => new Date(current.getFullYear(), current.getMonth() + 1, 1))}><ChevronRight /></button>
            </header>
            <div className="availability-week-labels">{['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map((day) => <span key={day}>{day}</span>)}</div>
            <div className="availability-calendar-grid">
              {calendarCells.map((cell) => {
                const stat = calendarStats.get(cell.key) || {};
                const tone = stat.empty > 0 ? 'danger' : stat.limited > 0 ? 'warning' : stat.committedUnits > 0 ? 'busy' : stat.tentative > 0 ? 'tentative' : 'free';
                return (
                  <button
                    key={cell.key}
                    type="button"
                    className={`${cell.inMonth ? '' : 'outside'} ${selectedCalendarDate === cell.key ? 'selected' : ''} tone-${tone}`}
                    onClick={() => setSelectedCalendarDate(cell.key)}
                  >
                    <strong>{cell.date.getDate()}</strong>
                    <span>{stat.committedUnits ? `${stat.committedUnits} unidades` : stat.tentative ? `${stat.tentative} tentativas` : 'Sin reservas'}</span>
                    {stat.empty > 0 ? <small>{stat.empty} agotado{stat.empty === 1 ? '' : 's'}</small> : stat.limited > 0 ? <small>{stat.limited} limitado{stat.limited === 1 ? '' : 's'}</small> : stat.committedProducts > 0 ? <small>{stat.committedProducts} productos</small> : null}
                  </button>
                );
              })}
            </div>
          </div>

          <aside className="availability-day-detail">
            <header>
              <span>DETALLE DEL DÍA</span>
              <h3>{formatDate(selectedCalendarDate)}</h3>
              <p>{selectedDayRows.length} productos con movimiento.</p>
            </header>
            <div className="availability-day-list">
              {selectedDayRows.length === 0 ? (
                <div className="availability-day-empty"><CheckCircle2 /><strong>Día sin compromisos</strong><p>Todo el inventario está libre según las reservas registradas.</p></div>
              ) : selectedDayRows.slice(0, 80).map(({ item, summary }) => (
                <article key={item.id}>
                  <ProductImage item={item} alt={item.name} fallback={<span>{String(item.name || '?').slice(0, 2)}</span>} />
                  <div><strong>{item.name}</strong><small>{item.category || 'Sin categoría'}</small></div>
                  <div><b>{summary.hardReservedQty}</b><small>comprometido</small></div>
                  {summary.stockControlled ? <div><b>{summary.projectedAvailable}</b><small>disponible</small></div> : <div><small>Sin control de stock</small></div>}
                </article>
              ))}
            </div>
          </aside>
        </section>
      )}

      {reportPreview ? (
        <div className="orders-modal-backdrop document-preview-backdrop" style={{ zIndex: 4500 }}>
          <section className="orders-modal orders-preview-modal" role="dialog" aria-modal="true" aria-labelledby="availability-report-title">
            <header className="orders-modal-head"><div><h3 id="availability-report-title">{reportPreview.title}</h3><p>{reportPreview.kind === 'commitments' ? 'Tabla de contratos, entrega y recojo y fecha del evento. Formato carta horizontal.' : reportPreview.kind === 'contracts' ? 'Detalle por contrato: stock propio, comprometido, libre y subalquiladoras. Formato carta.' : 'Reporte detallado de los productos y filtros seleccionados. Formato carta.'}</p></div><button type="button" className="orders-modal-close" aria-label="Cerrar reporte" onClick={closeReport}><X /></button></header>
            <div className="orders-preview-body">
              {reportPreview.loading ? <p role="status" style={{ padding: '2rem' }}>Preparando reporte con todos los contratos...</p>
                : reportPreview.error ? <div role="alert" style={{ padding: '2rem' }}><p>{reportPreview.error}</p><button type="button" className="primary-button" onClick={() => generateReport(reportPreview.kind)}>Reintentar</button></div>
                  : <iframe ref={reportFrame} title="Reporte de disponibilidad" src={reportPreview.url} className="orders-document-frame" />}
            </div>
            <footer className="orders-modal-foot"><button type="button" className="ghost-button" onClick={closeReport}>Cerrar</button>
              {reportPreview.url ? <><a className="ghost-button" href={reportPreview.url} download={reportPreview.fileName}>Descargar PDF</a><a className="ghost-button" href={reportPreview.url} target="_blank" rel="noopener noreferrer">Abrir PDF</a><button type="button" className="primary-button" onClick={() => { try { reportFrame.current?.contentWindow?.focus(); reportFrame.current?.contentWindow?.print(); } catch { window.open(reportPreview.url, '_blank', 'noopener,noreferrer'); } }}>Imprimir / guardar PDF</button></> : null}
            </footer>
          </section>
        </div>
      ) : null}
      {selectedCommitmentRow ? (
        <div className="availability-modal-backdrop" role="presentation" onMouseDown={() => setSelectedCommitmentRow(null)}>
          <section
            className="availability-contracts-modal availability-commitment-detail"
            role="dialog"
            aria-modal="true"
            aria-labelledby="availability-contracts-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>INVENTARIO COMPROMETIDO</span>
                <h3 id="availability-contracts-title">{selectedCommitmentRow.item.name}</h3>
                <p>
                  {selectedCommitmentRow.stockControlled ? <>Stock {selectedCommitmentRow.totalStock} · Alquilado {selectedCommitmentRow.hardReservedQty} · Disponible {selectedCommitmentRow.projectedAvailable}</> : <>Sin control de stock · Alquilado en el período: {selectedCommitmentRow.hardReservedQty}</>}
                </p>
              </div>
              <div className="availability-commitment-actions"><button type="button" className="primary-button" onClick={() => generateReport('commitments')}><Printer size={16} /> Imprimir tabla</button><button type="button" aria-label="Cerrar" onClick={() => setSelectedCommitmentRow(null)}><X /></button></div>
            </header>
            <div className="availability-contracts-modal-list">
              {selectedCommitments.map((record, index) => {
                const dates = commitmentDates(record);
                const code = record.contractCode || record.orderCode || record.quoteCode || record.code || 'Sin código';
                const typeLabel = record.type === 'cotizacion' ? 'Cotización tentativa' : record.type === 'orden' ? 'Orden confirmada' : record.commitmentTone === 'tentative' ? 'Contrato tentativo' : 'Contrato';
                return (
                  <article key={`${record.id}-${record.type}-${index}`}>
                    <div className="availability-contracts-modal-code">
                      <small>{typeLabel}</small>
                      <strong>{code}</strong>
                      {record.orderCode && record.contractCode ? <span>Orden {record.orderCode}</span> : null}
                    </div>
                    <div><small>Cliente</small><strong>{record.customerName || 'Sin cliente'}</strong><span>{record.eventType || 'Evento no especificado'}</span></div>
                    <div><small>Entrega y recojo</small><strong>{formatDate(dates.delivery)}</strong><span>hasta {formatDate(dates.pickup)}</span></div>
                    <div><small>Fecha del evento</small><strong>{formatDate(dates.event)}</strong></div>
                    <div><small>Lugar</small><strong>{getRecordLocation(record, clientById)}</strong><span>{record.city || 'Sin ciudad registrada'}</span></div>
                    <div className="availability-contracts-modal-qty"><small>Alquilado</small><strong>{record.quantity || 0}</strong></div>
                  </article>
                );
              })}
              {selectedCommitments.length === 0 ? (
                <div className="availability-contracts-empty">Este producto no tiene contratos comprometidos en el periodo seleccionado.</div>
              ) : null}
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}

export default AvailabilitySection;
