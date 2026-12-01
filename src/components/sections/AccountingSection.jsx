import { getCashMovementBeneficiary, getCashMovementRegistrant } from '../../utils/cashMovementParties.js';
import DailyGuaranteeApplications from '../DailyGuaranteeApplications.jsx';
import VipAccountWorkspace from './VipAccountWorkspace.jsx';
import { getDailyGuaranteeApplications } from '../../utils/dailyGuaranteeApplications.js';
import DigitalCashTable from '../DigitalCashTable.jsx';
import { buildDigitalBankLedger } from '../../utils/digitalBankLedger.js';
import ContractCollectionHistory from './ContractCollectionHistory.jsx';
import { reflectDigitalContractCash } from '../../utils/digitalContractCash.js';
import { canManageAccounting } from '../../utils/permissions.js';
import { buildFundDeliveryStatement, buildFundDeliveryDocumentHtml } from '../../utils/fundDeliveryDocument.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../services/api';
import { buildPettyCashFundTimeline, summarizePettyCashHistory } from '../../utils/pettyCashFund';
import { matchesPettyCashChannel, pettyCashBoxLabel, PETTY_DIGITAL_ACCOUNTS } from '../../utils/pettyCashChannel.js';
import { getPettyExpenseCategories, resolvePettyExpenseCategory } from '../../utils/pettyExpenseCategories';
import DailyCashTable from '../DailyCashTable';
import { resolveCashMovementTimestamp } from '../../utils/economicReceiptTimestamp';
import { attachCashLedgerOrder, compareCashLedgerOrder, getCashBusinessDate, getCashEffectiveDate } from '../../utils/cashLedgerOrder';
import { DAILY_CASH_COLUMNS, getFundDeliveryCoverage, buildDailyCashRow, buildBigCashFundTimeline, filterDailyCashRows, createDailyCashWorkbook, buildDailyCashReportHtml } from '../../utils/dailyCashReport';
import { cashMovementMatchesContractReferences } from '../../utils/contractCashLinks';
import {
  getCommercialContractCode,
  getRentalReceivableEventDate,
  createRentalReceivableExclusionMatcher,
} from '../../utils/accountingRentals';
import { calculateReceivableBreakdown, getConfirmedContractLedgerPaidBs } from '../../utils/receivables';
import {
  calculateGuaranteePaidEvidence,
  calculateGuaranteeSettlement,
  getGuaranteeLedgerEvidence,
  getGuaranteeResolutionLabel,
  getStoredGuaranteeValidation,
} from '../../utils/guaranteeSettlement';

const getInputDate = (baseDate = new Date()) => {
  const cloned = new Date(baseDate);
  cloned.setMinutes(cloned.getMinutes() - cloned.getTimezoneOffset());
  return cloned.toISOString().slice(0, 10);
};

const toNumber = (value) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const sumBy = (rows, getter) => Number(rows.reduce((sum, row) => sum + toNumber(getter(row)), 0).toFixed(2));

const normalizeText = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const getPendingReturnItemsForRental = (rental) => {
  if (!rental?.operational?.clientPendingPickup?.active) return [];
  const rows = Array.isArray(rental.operational.clientPendingPickup.items)
    ? rental.operational.clientPendingPickup.items
    : [];
  return rows
    .map((line) => ({
      itemId: String(line?.itemId ?? '').trim(),
      itemName: String(line?.itemName ?? line?.name ?? 'Ítem').trim() || 'Ítem',
      quantity: Math.max(0, Math.trunc(toNumber(line?.pendingQty ?? line?.quantity))),
      note: String(line?.note ?? '').trim(),
    }))
    .filter((line) => line.quantity > 0);
};

const getPendingReturnItemsForLegacy = (row) => (Array.isArray(row?.items) ? row.items : [])
  .map((line) => ({
    itemId: String(line?.itemId ?? '').trim(),
    itemName: String(line?.itemName ?? line?.name ?? 'Ítem').trim() || 'Ítem',
    quantity: Math.max(0, Math.trunc(toNumber(line?.quantity))),
    status: normalizeText(line?.status).replace(/\s+/g, '_'),
    note: String(line?.note ?? line?.observations ?? '').trim(),
  }))
  // "Por devolver" es material que sigue físicamente con el cliente.
  // Daños y faltantes tienen su propia columna y no deben mezclarse aquí.
  .filter((line) => line.quantity > 0 && ['pending_return', 'pendiente_devolucion', 'pendiente'].includes(line.status));

const formatPendingReturnItems = (items) => {
  const rows = Array.isArray(items) ? items.filter((line) => toNumber(line?.quantity) > 0) : [];
  return rows.length > 0
    ? rows.map((line) => `${Math.trunc(toNumber(line.quantity))}× ${line.itemName}`).join(' · ')
    : '-';
};


const consolidateReturnIssueLines = (rows, scopeKey = '') => {
  const source = Array.isArray(rows) ? rows : [];
  const groups = new Map();

  source.forEach((line, index) => {
    const lineKey = String(line?.lineKey ?? '').trim();
    const itemId = String(line?.itemId ?? '').trim();
    const itemName = String(line?.itemName ?? line?.name ?? 'Item').trim() || 'Item';
    const rowScope = String(
      scopeKey
      || line?.rentalId
      || line?.contractId
      || line?.orderCode
      || line?.contractCode
      || '',
    ).trim();
    const identity = lineKey || (itemId ? `item:${itemId}` : `name:${normalizeText(itemName)}`);
    const groupKey = `${rowScope}|${identity}`;
    const previousProcessedQty = Math.max(0, toNumber(line?.previousProcessedQty));
    const createdAtMs = new Date(
      line?.partialRegisteredAt
      ?? line?.registeredAt
      ?? line?.updatedAt
      ?? line?.createdAt
      ?? 0,
    ).getTime();

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        groupKey,
        lineKey,
        itemId,
        itemName,
        stages: new Map(),
      });
    }

    const group = groups.get(groupKey);
    const stageKey = String(previousProcessedQty);
    const existing = group.stages.get(stageKey);
    const candidate = {
      line,
      index,
      previousProcessedQty,
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
    };

    // Una segunda recepción puede volver a traer el snapshot completo de una
    // línea ya procesada. Para el mismo punto de avance conservamos únicamente
    // la versión más reciente y evitamos contarla dos veces.
    if (
      !existing
      || candidate.createdAtMs > existing.createdAtMs
      || (candidate.createdAtMs === existing.createdAtMs && candidate.index > existing.index)
    ) {
      group.stages.set(stageKey, candidate);
    }
  });

  return Array.from(groups.values()).map((group) => {
    const stages = Array.from(group.stages.values())
      .sort((left, right) => (
        left.previousProcessedQty - right.previousProcessedQty
        || left.createdAtMs - right.createdAtMs
        || left.index - right.index
      ));
    const lastStage = stages[stages.length - 1];
    const lastLine = lastStage?.line ?? {};
    const damagedQty = stages.reduce((sum, stage) => sum + Math.max(0, toNumber(stage.line?.damagedQty)), 0);
    // Los faltantes de una recepción intermedia son provisionales si luego
    // existe una recepción que avanza previousProcessedQty. Solo el último
    // estado vigente conserva faltantes.
    const missingQty = Math.max(0, toNumber(lastLine?.missingQty));

    const findLastPositive = (field) => {
      for (let index = stages.length - 1; index >= 0; index -= 1) {
        const value = Math.max(0, toNumber(stages[index].line?.[field]));
        if (value > 0) return value;
      }
      return 0;
    };
    const findLastText = (...fields) => {
      for (let index = stages.length - 1; index >= 0; index -= 1) {
        for (const field of fields) {
          const value = String(stages[index].line?.[field] ?? '').trim();
          if (value) return value;
        }
      }
      return '';
    };

    const damagedUnitChargeBs = findLastPositive('damagedUnitChargeBs');
    const missingUnitChargeBs = findLastPositive('missingUnitChargeBs');
    const computedPenaltyBs = Number((
      damagedQty * damagedUnitChargeBs
      + missingQty * missingUnitChargeBs
    ).toFixed(2));
    const fallbackPenaltyBs = stages.reduce(
      (max, stage) => Math.max(max, Math.max(0, toNumber(stage.line?.penaltyBs))),
      0,
    );
    const penaltyBs = computedPenaltyBs > 0 ? computedPenaltyBs : fallbackPenaltyBs;

    return {
      ...lastLine,
      lineKey: group.lineKey || String(lastLine?.lineKey ?? '').trim(),
      itemId: group.itemId || String(lastLine?.itemId ?? '').trim(),
      itemName: group.itemName,
      damagedQty,
      missingQty,
      damagedUnitChargeBs,
      missingUnitChargeBs,
      damagedFeeBs: Number((damagedQty * damagedUnitChargeBs).toFixed(2)),
      missingFeeBs: Number((missingQty * missingUnitChargeBs).toFixed(2)),
      penaltyBs,
      damageNote: findLastText('damageNote', 'note'),
      chargeOwner: findLastText('chargeOwner') || 'cliente',
    };
  });
};


const groupReturnIssuesByContract = (rows) => {
  const source = Array.isArray(rows) ? rows : [];
  const groups = new Map();

  source.forEach((row, index) => {
    const rentalId = String(row?.rentalId ?? '').trim();
    const contractId = String(row?.contractId ?? '').trim();
    const contractCode = String(row?.contractCode ?? '').trim();
    const orderCode = String(row?.orderCode ?? '').trim();
    const key = rentalId || contractId || `${contractCode}|${orderCode}` || `issue-${index}`;

    if (!groups.has(key)) {
      groups.set(key, {
        id: `return-issue-contract-${key}`,
        rentalId,
        contractId,
        contractCode,
        orderCode,
        customerName: row?.customerName ?? '',
        responsibleName: row?.responsibleName ?? '',
        eventDate: row?.eventDate ?? '',
        returnedAt: row?.returnedAt ?? row?.createdAt ?? '',
        status: 'Liquidacion',
        isLegacy: Boolean(row?.isLegacy),
        legacyId: row?.legacyId ?? '',
        legacySource: row?.legacySource ?? null,
        items: [],
        penaltyBs: 0,
        settledDamageBs: 0,
        pendingDamageBs: 0,
        damagedQty: 0,
        missingQty: 0,
        internalLossBs: 0,
      });
    }

    const group = groups.get(key);
    group.items.push(row);
    group.penaltyBs = Number((group.penaltyBs + toNumber(row?.penaltyBs)).toFixed(2));
    group.settledDamageBs = Number((group.settledDamageBs + toNumber(row?.settledDamageBs)).toFixed(2));
    group.pendingDamageBs = Number((group.pendingDamageBs + toNumber(row?.pendingDamageBs)).toFixed(2));
    group.damagedQty += Math.max(0, toNumber(row?.damagedQty));
    group.missingQty += Math.max(0, toNumber(row?.missingQty));
    if (row?.chargeOwner !== 'cliente') {
      group.internalLossBs = Number((group.internalLossBs + toNumber(row?.penaltyBs)).toFixed(2));
    }

    const currentReturnedAt = new Date(group.returnedAt ?? 0).getTime();
    const candidateReturnedAt = new Date(row?.returnedAt ?? row?.createdAt ?? 0).getTime();
    if (
      Number.isFinite(candidateReturnedAt)
      && (!Number.isFinite(currentReturnedAt) || candidateReturnedAt > currentReturnedAt)
    ) {
      group.returnedAt = row?.returnedAt ?? row?.createdAt ?? group.returnedAt;
    }

    if (!group.customerName && row?.customerName) group.customerName = row.customerName;
    if (!group.responsibleName && row?.responsibleName) group.responsibleName = row.responsibleName;
    if (!group.eventDate && row?.eventDate) group.eventDate = row.eventDate;
  });

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      itemCount: group.items.length,
      pendingBs: group.pendingDamageBs,
      hasClientPending: group.pendingDamageBs > 0.009,
      hasInternalLoss: group.items.some((item) => item?.chargeOwner !== 'cliente'),
      stateLabel: group.pendingDamageBs > 0.009
        ? 'Por cobrar'
        : group.items.every((item) => item?.chargeOwner !== 'cliente')
          ? 'Pérdida interna'
          : 'Cobrado / cubierto',
    }))
    .sort((a, b) => new Date(b?.returnedAt ?? 0) - new Date(a?.returnedAt ?? 0));
};

const ACCOUNTING_TIME_ZONE = 'America/La_Paz';
const accountingDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ACCOUNTING_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

const getDateKey = (value) => {
  const rawValue = String(value ?? '').trim();
  if (!rawValue) return '';
  // Una fecha comercial pura no tiene zona horaria y debe conservarse tal cual.
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawValue)) return rawValue;
  const parsed = new Date(rawValue);
  if (Number.isNaN(parsed.getTime())) return '';
  // Caja Grande usa el día comercial de Bolivia: 00:00:00 a 23:59:59.
  const parts = accountingDayFormatter.formatToParts(parsed);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return map.year && map.month && map.day ? `${map.year}-${map.month}-${map.day}` : '';
};

const getHourLabel = (value) => {
  const parsed = new Date(value ?? '');
  if (Number.isNaN(parsed.getTime())) return '--:--';
  return parsed.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', hour12: false });
};

const getLongHourLabel = (value) => {
  const parsed = new Date(value ?? '');
  if (Number.isNaN(parsed.getTime())) return '--:--';
  return parsed.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', hour12: true });
};

const getMonthKey = (value) => {
  const dateKey = getDateKey(value);
  return dateKey ? dateKey.slice(0, 7) : '';
};

const MONTH_SHORT_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const getMonthLabel = (monthKey) => {
  const [, month] = String(monthKey ?? '').split('-');
  const index = Number(month) - 1;
  return MONTH_SHORT_LABELS[index] ?? monthKey;
};

const getMonthStartInput = (dateKey) => {
  const parsed = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  return getInputDate(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
};

const getPeriodRange = (dateKey, period) => {
  const parsed = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return { dateFrom: dateKey, dateTo: dateKey };
  if (period === 'month') {
    return {
      dateFrom: getInputDate(new Date(parsed.getFullYear(), parsed.getMonth(), 1)),
      dateTo: getInputDate(new Date(parsed.getFullYear(), parsed.getMonth() + 1, 0)),
    };
  }
  if (period === 'week') {
    const day = parsed.getDay();
    const mondayOffset = day === 0 ? -6 : 1 - day;
    const monday = new Date(parsed);
    monday.setDate(parsed.getDate() + mondayOffset);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { dateFrom: getInputDate(monday), dateTo: getInputDate(sunday) };
  }
  if (period === 'recent') {
    const dateFrom = new Date(parsed);
    dateFrom.setDate(dateFrom.getDate() - 89);
    return { dateFrom: getInputDate(dateFrom), dateTo: dateKey };
  }
  return { dateFrom: dateKey, dateTo: dateKey };
};

const isBigCash = (movement) => String(movement?.cashBoxType ?? '').toUpperCase() === 'BIG_CASH';
const isPettyCash = (movement) => String(movement?.cashBoxType ?? '').toUpperCase() === 'PETTY_CASH';
const isGuaranteeMovement = (movement) =>
  String(movement?.type ?? '').toLowerCase() === 'ingreso_garantia'
  || String(movement?.category ?? '').toLowerCase() === 'garantia';
const isConfirmedGuaranteeReturnMovement = (movement) =>
  normalizeText(movement?.accountingTag) === 'guarantee_refund'
  || normalizeText(movement?.category) === 'garantia_devuelta_manual'
  || normalizeText(movement?.type) === 'egreso_devolucion_garantia_manual';
const isOpeningCashMovement = (movement) =>
  normalizeText(movement?.type) === 'apertura'
  || normalizeText(movement?.category) === 'apertura'
  || normalizeText(movement?.accountingTag) === 'opening_balance';
const isVoidedCashMovement = (movement) =>
  String(movement?.receiptStatus ?? '').toLowerCase() === 'anulado'
  || Boolean(movement?.voidedAt);
const isArchivedAccountingRecord = (record) => Boolean(
  record?.deletedAt
  || record?.accountingArchivedAt
  || record?.accountingPeriodStatus === 'archived'
);
const isDeletedCashMovement = (movement) => Boolean(movement?.deletedAt);


const PAYMENT_METHOD_META = {
  efectivo: { label: 'Efectivo', shortLabel: 'EFE', className: 'cash' },
  qr: { label: 'QR', shortLabel: 'QR', className: 'qr' },
  transferencia: { label: 'Transferencia', shortLabel: 'TRF', className: 'transfer' },
  sin_metodo: { label: 'Sin metodo', shortLabel: 'S/M', className: 'missing' },
};
const QR_ACCOUNT_OPTIONS = ['CIDRE', 'BCP', 'MERCANTIL', 'BNB', 'BANCO FIE'];

const PETTY_DEBT_TYPES = {
  payable: {
    label: 'Deuda por pagar',
    shortLabel: 'Por pagar',
    className: 'pending',
  },
  lia_reimbursement: {
    label: 'Reembolso Sra. Lia',
    shortLabel: 'Por cobrar Lia',
    className: 'receivable',
  },
};

const createPettySectorPage = () => ({ rows: [], total: 0, hasMore: false, loading: false, error: '' });

const normalizeCashDebtKind = (value) => {
  const normalized = normalizeText(value).replace(/\s+/g, '_');
  if (normalized.includes('lia') || normalized.includes('reembolso') || normalized.includes('cobrar')) return 'lia_reimbursement';
  return 'payable';
};

const getCashDebtMeta = (debt) => PETTY_DEBT_TYPES[normalizeCashDebtKind(debt?.debtKind ?? debt?.kind ?? debt?.category)] ?? PETTY_DEBT_TYPES.payable;

const normalizePaymentMethod = (value) => {
  const normalized = normalizeText(value).replace(/\s+/g, '_');
  if (!normalized) return 'sin_metodo';
  if (normalized.includes('qr')) return 'qr';
  if (normalized.includes('transfer')) return 'transferencia';
  if (normalized.includes('efect')) return 'efectivo';
  return normalized;
};

const getPaymentMethodMeta = (value) => {
  const key = normalizePaymentMethod(value);
  return PAYMENT_METHOD_META[key] ?? {
    label: String(value ?? 'Otro').trim() || 'Otro',
    shortLabel: 'OTR',
    className: 'other',
  };
};

const getPaymentMethodLabel = (movement) => {
  const method = normalizePaymentMethod(movement?.paymentMethod);
  const meta = getPaymentMethodMeta(method);
  const account = String(movement?.paymentAccount ?? '').trim();
  return method === 'qr' && account ? `${meta.label} - ${account}` : meta.label;
};

const getCollectionConceptLabel = (movement) => {
  const target = normalizeText(movement?.collectionTarget ?? movement?.accountingTag ?? movement?.category ?? movement?.type);
  if (target.includes('extra') || target.includes('cobro_extra')) return 'Cobro extra';
  if (target.includes('damage') || target.includes('dano') || target.includes('faltante')) return 'Daños / faltantes';
  if (target.includes('transport')) return 'Transporte';
  if (target.includes('guarantee') || target.includes('garantia')) return 'Garantía';
  if (target.includes('rental') || target.includes('alquiler') || target.includes('contract') || target.includes('adelanto')) return 'Alquiler / contrato';
  return String(movement?.description ?? 'Cobro').trim() || 'Cobro';
};

const getReceivableCollectionReferences = (row) => ({
  key: String(row?.id ?? ''),
  contractIds: [row?.contractId],
  rentalIds: [row?.id],
  contractCodes: [row?.contractCode],
  orderCodes: [row?.orderCode],
  createdAtMs: Number(row?.contractCreatedAtMs ?? 0),
});

function CashIcon({ kind }) {
  if (kind === 'safe') {
    return <img className="asset-icon safe-asset-icon" src="/imagenes/caja-fuerte.png" alt="" aria-hidden="true" />;
  }

  if (kind === 'petty') {
    return <img className="asset-icon wallet-asset-icon" src="/imagenes/billetera.png" alt="" aria-hidden="true" />;
  }

  const paths = {
    big: (
      <>
        <rect x="4" y="6" width="16" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.8" />
      </>
    ),
    summary: (
      <>
        <rect x="6" y="5" width="12" height="14" rx="2" />
        <path d="M9 9h6M9 13h6" />
      </>
    ),
    flow: (
      <>
        <path d="M5 12h14" />
        <path d="m15 8 4 4-4 4" />
      </>
    ),
    table: (
      <>
        <rect x="4.5" y="5" width="15" height="14" rx="2" />
        <path d="M8 9h8M8 13h8" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {paths[kind] ?? paths.summary}
      </g>
    </svg>
  );
}

function MiniIcon({ kind }) {
  const paths = {
    calendar: (
      <>
        <rect x="5" y="6" width="14" height="13" rx="2" />
        <path d="M8 4v4M16 4v4M5 10h14" />
      </>
    ),
    report: (
      <>
        <path d="M7 4h8l3 3v13H7z" />
        <path d="M15 4v4h4M9.5 11h7M9.5 15h5" />
      </>
    ),
    chevron: (
      <>
        <path d="m8 10 4 4 4-4" />
      </>
    ),
    search: (
      <>
        <circle cx="11" cy="11" r="5" />
        <path d="m15 15 4 4" />
      </>
    ),
    export: (
      <>
        <path d="M12 4v10" />
        <path d="m8 10 4 4 4-4" />
        <path d="M5 20h14" />
      </>
    ),
    more: (
      <>
        <path d="M12 6h.01M12 12h.01M12 18h.01" />
      </>
    ),
    up: (
      <>
        <path d="M12 19V5" />
        <path d="m7 10 5-5 5 5" />
      </>
    ),
    down: (
      <>
        <path d="M12 5v14" />
        <path d="m7 14 5 5 5-5" />
      </>
    ),
    chart: (
      <>
        <path d="M5 18h14" />
        <path d="M7 15v-4M12 15V7M17 15v-7" />
      </>
    ),
    info: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 16v-4M12 8h.01" />
      </>
    ),
    cart: (
      <>
        <path d="M5 5h2l1.2 8.2a2 2 0 0 0 2 1.7h5.8a2 2 0 0 0 1.9-1.4L20 8H8" />
        <circle cx="10" cy="19" r="1" />
        <circle cx="17" cy="19" r="1" />
      </>
    ),
    lock: (
      <>
        <rect x="6" y="10" width="12" height="10" rx="2" />
        <path d="M9 10V7a3 3 0 0 1 6 0v3" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {paths[kind] ?? paths.report}
      </g>
    </svg>
  );
}

function AccountingSection({
  activeModule = 'contabilidad',
  clients = [],
  personnelBundle = { employees: [] },
  cashSummary = null,
  cashMovements: allCashMovements = [],
  cashDebts: allCashDebts = [],
  cashReturnIssues = [],
  cashMovementMeta = { total: 0, visible: 0, truncated: false },
  operationsLoading = false,
  onEnsureCommercialData,
  cashSessions = [],
  rentals = [],
  contracts = [],
  hiddenContracts = [],
  supplierBundle = { suppliers: [], quotes: [], loans: [] },
  currentUser = null,
  formatBs,
  formatDate,
  formatDateTime,
  onOpenCashSession,
  onCloseCashSession,
  onCreateCashMovement,
  onApproveFundDelivery,
  onUpdatePettyExpense,
  onDeletePettyExpense,
  onCreateCashDebt,
  onPayCashDebt,
  onDeleteCashDebt,
  onUpdateSupplierLoanStatus,
  onVoidAndReplaceCashMovementReceipt,
  onCollectReceivable,
  onPrintCashMovementReceipt,
  onPrintContractDocument,
}) {
  const isPettyView = activeModule.startsWith('contabilidad_caja_chica');
  const isDigitalPetty = activeModule === 'contabilidad_caja_chica_digital';
  const pettyChannel = isDigitalPetty ? 'digital' : 'cash';
  const pettyMethod = isDigitalPetty ? 'qr' : 'efectivo';
  const pettyLabel = pettyCashBoxLabel(pettyChannel);
  const cashMovements = useMemo(() => allCashMovements.filter(row => !isPettyView
    || !isPettyCash(row) || matchesPettyCashChannel(row, pettyChannel)), [allCashMovements, isPettyView, pettyChannel]);
  const cashDebts = useMemo(() => allCashDebts.filter(row => !isPettyView
    || matchesPettyCashChannel(row, pettyChannel)), [allCashDebts, isPettyView, pettyChannel]);
  const [selectedDate, setSelectedDate] = useState(() => getInputDate());
  const [legacyReceivableRows, setLegacyReceivableRows] = useState([]);
  const [supplierContractPreview, setSupplierContractPreview] = useState(null);
  const [visibleRows, setVisibleRows] = useState({ incomes: 5, transfers: 5, expenses: 5 });
  const [bigCashTypeFilter, setBigCashTypeFilter] = useState('all');
  const [bigCashPeriod, setBigCashPeriod] = useState('recent');
  const [bigCashQuery, setBigCashQuery] = useState('');
  const [bigCashWorkspaceTab, setBigCashWorkspaceTab] = useState('summary');
  const [dailyColumnFilters, setDailyColumnFilters] = useState({});
  const [fundBoxType, setFundBoxType] = useState('BIG_CASH');
  const [fundModal, setFundModal] = useState(null);
  const [customPettyCategories, setCustomPettyCategories] = useState([]);
  const [newPettyCategoryOpen, setNewPettyCategoryOpen] = useState(false);
  const [newPettyCategoryName, setNewPettyCategoryName] = useState('');
  const [pettyCategoryBusy, setPettyCategoryBusy] = useState(false);
  const [pettyCategoryError, setPettyCategoryError] = useState('');
  const [editingPettyCategoryId, setEditingPettyCategoryId] = useState(null);
  const pettyExpenseCategories = useMemo(() => getPettyExpenseCategories(customPettyCategories), [customPettyCategories]);
  const editPettyCategory = () => {
    const category = pettyExpenseCategories.find(row => row.id === cashForm.category);
    if (!category || pettyCategoryBusy) return;
    setEditingPettyCategoryId(category.id); setNewPettyCategoryName(category.label);
    setNewPettyCategoryOpen(true); setPettyCategoryError('');
  };
  useEffect(() => {
    if (!isPettyView) return;
    let cancelled = false;
    api.cash.getPettyCategories().then(result => {
      if (!cancelled) { setCustomPettyCategories(result.categories ?? []); setPettyCategoryError(''); }
    }).catch(error => { if (!cancelled) setPettyCategoryError(error.message); });
    return () => { cancelled = true; };
  }, [activeModule, isPettyView]);
  const savePettyCategory = async () => {
    if (pettyCategoryBusy) return;
    setPettyCategoryBusy(true); setPettyCategoryError('');
    try {
      const result = editingPettyCategoryId ? await api.cash.renamePettyCategory(editingPettyCategoryId, newPettyCategoryName) : await api.cash.createPettyCategory(newPettyCategoryName);
      setCustomPettyCategories(result.categories ?? []);
      setCashForm(current => ({ ...current, category: result.category.id }));
      setNewPettyCategoryName(''); setNewPettyCategoryOpen(false); setEditingPettyCategoryId(null);
    } catch (error) { setPettyCategoryError(error.message); }
    finally { setPettyCategoryBusy(false); }
  };
  const [fundHistoryOpen, setFundHistoryOpen] = useState(false);
  const [fundHistoryView, setFundHistoryView] = useState('all');
  const [fundSubmitting, setFundSubmitting] = useState(false);
  const [fundActionError, setFundActionError] = useState('');
  const [fundApprovalBusyId, setFundApprovalBusyId] = useState('');
  const [fundForm, setFundForm] = useState(() => ({
    amountBs: '', paymentMethod: 'efectivo', paymentAccount: '', description: '', createdAt: '',
    recipientName: '', recipientDocument: '', notes: '',
  }));
  const [bigCashWorkspaceQuery, setBigCashWorkspaceQuery] = useState('');
  const [receivablesView, setReceivablesView] = useState('pending');
  const [guaranteesView, setGuaranteesView] = useState('pending');
  const [returnIssuesView, setReturnIssuesView] = useState('pending');
  const needsReceivableDetail = bigCashWorkspaceTab === 'receivables';
  const needsFinalizedReceivableDetail = needsReceivableDetail && receivablesView === 'finalized';
  const needsGuaranteeDetail = bigCashWorkspaceTab === 'guarantees';
  const needsIssueDetail = bigCashWorkspaceTab === 'issues';
  const [isExportingGuarantees, setIsExportingGuarantees] = useState(false);
  const [showReturnIssuesReport, setShowReturnIssuesReport] = useState(false);
  const [isExportingReturnIssues, setIsExportingReturnIssues] = useState(false);
  const [returnIssueDetailGroup, setReturnIssueDetailGroup] = useState(null);
  const [expandedFinalizedReceivableId, setExpandedFinalizedReceivableId] = useState('');
  const [showFinalizedReceivablesReport, setShowFinalizedReceivablesReport] = useState(false);
  const [isExportingFinalizedReceivables, setIsExportingFinalizedReceivables] = useState(false);
  const [exactFinalizedCollections, setExactFinalizedCollections] = useState({});
  const [loadingFinalizedCollectionIds, setLoadingFinalizedCollectionIds] = useState([]);
  const [finalizedCollectionsError, setFinalizedCollectionsError] = useState('');
  const [vipTopUpModalOpen, setVipTopUpModalOpen] = useState(false);
  const [vipTopUpSubmitting, setVipTopUpSubmitting] = useState(false);
  const [vipTopUpError, setVipTopUpError] = useState('');
  const [vipTopUpForm, setVipTopUpForm] = useState(() => ({ clientId: '', date: getInputDate(), amountBs: '', paymentMethod: 'efectivo', paymentAccount: '', reason: '', notes: '' }));
  const [vipReportClientId, setVipReportClientId] = useState('');
  const [showVipReport, setShowVipReport] = useState(false);
  const [isExportingVipReport, setIsExportingVipReport] = useState(false);
  const [accountLedgerKey, setAccountLedgerKey] = useState('all');
  const [accountLedgerData, setAccountLedgerData] = useState({
    accounts: [],
    rows: [],
    total: 0,
    summary: { incomeBs: 0, outBs: 0, netBs: 0 },
    loading: false,
    error: '',
  });
  const [receiptBrowserView, setReceiptBrowserView] = useState('gallery');
  const [receiptBrowserAccountKey, setReceiptBrowserAccountKey] = useState('all');
  const [receiptBrowserData, setReceiptBrowserData] = useState({
    accounts: [],
    rows: [],
    total: 0,
    loading: false,
    error: '',
  });
  const [bigCashWorkspaceRanges, setBigCashWorkspaceRanges] = useState(() => {
    const today = getInputDate();
    const recent = getPeriodRange(today, 'recent');
    return {
      summary: { dateFrom: recent.dateFrom, dateTo: recent.dateTo },
      accounts: { dateFrom: recent.dateFrom, dateTo: recent.dateTo },
      receipts: { dateFrom: recent.dateFrom, dateTo: recent.dateTo },
      receivables: { dateFrom: '', dateTo: '' },
      guarantees: { dateFrom: '', dateTo: '' },
      issues: { dateFrom: '', dateTo: '' },
      prepaid: { dateFrom: '', dateTo: '' },
      movements: { dateFrom: recent.dateFrom, dateTo: recent.dateTo },
      voided: { dateFrom: recent.dateFrom, dateTo: recent.dateTo },
      daily: { dateFrom: today, dateTo: today },
    };
  });
  useEffect(() => {
    if (!['receivables', 'guarantees', 'issues', 'prepaid'].includes(bigCashWorkspaceTab)) return;
    Promise.resolve(onEnsureCommercialData?.()).catch((commercialError) => {
      console.warn('[copetin] No se pudo cargar el detalle comercial de Caja Grande.', commercialError);
    });
  }, [bigCashWorkspaceTab, onEnsureCommercialData]);

  const [pettyCashTypeFilter, setPettyCashTypeFilter] = useState('all');
  const [pettyCashQuery, setPettyCashQuery] = useState('');
  const [digitalBank, setDigitalBank] = useState('all');
  const [pettyWorkspaceTab, setPettyWorkspaceTab] = useState('expenses');
  const [pettyWorkspaceRanges, setPettyWorkspaceRanges] = useState(() => ({
    expenses: { dateFrom: '', dateTo: '' },
    advances: { dateFrom: '', dateTo: '' },
    suppliers: { dateFrom: '', dateTo: '' },
    debts: { dateFrom: '', dateTo: '' },
  }));
  const [accountingSectionReportBusy, setAccountingSectionReportBusy] = useState('');
  const [isPettyHistoryOpen, setIsPettyHistoryOpen] = useState(false);
  const [pettyHistorySource, setPettyHistorySource] = useState(null);
  const [pettyHistoryLoading, setPettyHistoryLoading] = useState(false);
  const [pettyHistoryError, setPettyHistoryError] = useState('');
  const [pettyHistoryMeta, setPettyHistoryMeta] = useState({ total: 0, hasMore: false, summary: null });
  const [pettySectorPages, setPettySectorPages] = useState(() => ({
    expenses: createPettySectorPage(),
    advances: createPettySectorPage(),
    suppliers: createPettySectorPage(),
    debts: createPettySectorPage(),
  }));
  const pettySectorRequestRef = useRef({});
  const [pettyHistoryFilters, setPettyHistoryFilters] = useState({
    dateFrom: '',
    dateTo: '',
    movement: 'all',
    category: 'all',
    query: '',
  });
  const [cashModal, setCashModal] = useState(null);
  const [editingPettyExpense, setEditingPettyExpense] = useState(null);
  const receiptFileRef = useRef(null);
  const receiptUploadRequest = useRef(0);
  const [receiptUploading, setReceiptUploading] = useState(false);
  const attachCashReceipt = async event => {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file || receiptUploading) return;
    const request = ++receiptUploadRequest.current;
    setReceiptUploading(true); setCashActionError('');
    try {
      if (!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type)) throw new Error('Selecciona una imagen JPG, PNG o WEBP, o un PDF.');
      const attachment = await api.uploads.cashReceipt(file);
      if (receiptUploadRequest.current === request) setCashForm(current => ({ ...current, receiptAttachment: attachment }));
    } catch (error) { if (receiptUploadRequest.current === request) setCashActionError(error.message || 'No se pudo adjuntar el comprobante.'); }
    finally { if (receiptUploadRequest.current === request) setReceiptUploading(false); }
  };
  const [advancePersonnelOptions, setAdvancePersonnelOptions] = useState([]);
  const [advancePersonnelLoading, setAdvancePersonnelLoading] = useState(false);
  const [advancePersonnelError, setAdvancePersonnelError] = useState('');
  const [bigCashListModal, setBigCashListModal] = useState(null);
  const [bigCashListQuery, setBigCashListQuery] = useState('');
  const [bigCashListMonth, setBigCashListMonth] = useState('');
  const [voidReceiptModal, setVoidReceiptModal] = useState(null);
  const [voidReceiptStep, setVoidReceiptStep] = useState('reason');
  const [voidReceiptReason, setVoidReceiptReason] = useState('');
  const [voidReceiptForm, setVoidReceiptForm] = useState({
    amountBs: '',
    description: '',
    category: '',
    paymentMethod: 'efectivo',
    paymentAccount: '',
    responsible: '',
    receipt: '',
    notes: '',
    linkedRentalId: '',
    debtId: '',
    supplierLoanId: '',
    debtKind: 'payable',
    debtDate: '',
    dueDate: '',
    employeeId: '',
    documentId: '',
    requestDate: '',
  });
  const [cashForm, setCashForm] = useState({
    amountBs: '',
    description: '',
    category: 'varios',
      receiptAttachment: null,
    paymentMethod: 'efectivo',
    paymentAccount: '',
    responsible: '',
    receipt: '',
    notes: '',
    linkedRentalId: '',
    debtId: '',
    supplierLoanId: '',
    debtKind: 'payable',
    debtDate: '',
    dueDate: '',
    employeeId: '',
    documentId: '',
    requestDate: '',
  });
  const [collectModal, setCollectModal] = useState(null);
  const [collectForm, setCollectForm] = useState({ amountBs: '', paymentMethod: 'efectivo', paymentAccount: '', receipt: '', note: '' });
  const [guaranteeRefundModal, setGuaranteeRefundModal] = useState(null);
  const [guaranteeRefundForm, setGuaranteeRefundForm] = useState({ paymentMethod: 'efectivo', paymentAccount: '', note: '' });
  const [legacyEconomicEditModal, setLegacyEconomicEditModal] = useState(null);
  const [legacyEconomicEditForm, setLegacyEconomicEditForm] = useState({ commercialPendingBs: '', guaranteePendingBs: '', guaranteeHeldBs: '', refundDueBs: '' });
  const [isSubmittingCash, setIsSubmittingCash] = useState(false);
  const [cashActionError, setCashActionError] = useState('');
  const [cashActionFeedback, setCashActionFeedback] = useState('');
  const [debtActionMenuId, setDebtActionMenuId] = useState('');
  const [pettyExpenseActionMenuId, setPettyExpenseActionMenuId] = useState('');
  const [advancePeopleQuery, setAdvancePeopleQuery] = useState('');
  const cashSubmitLockRef = useRef(false);

  const loadAccountLedger = useCallback(async () => {
    const range = bigCashWorkspaceRanges.accounts ?? {};
    setAccountLedgerData((current) => ({ ...current, loading: true, error: '' }));
    try {
      const result = await api.cash.getAccountLedger({
        accountKey: accountLedgerKey,
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        query: bigCashWorkspaceQuery,
        limit: 600,
      });
      setAccountLedgerData({
        accounts: Array.isArray(result?.accounts) ? result.accounts : [],
        rows: Array.isArray(result?.rows) ? result.rows : [],
        total: Number(result?.total ?? 0),
        summary: result?.summary ?? { incomeBs: 0, outBs: 0, netBs: 0 },
        loading: false,
        error: '',
      });
    } catch (error) {
      setAccountLedgerData((current) => ({
        ...current,
        loading: false,
        error: error?.message || 'No se pudo cargar el movimiento de la cuenta.',
      }));
    }
  }, [accountLedgerKey, bigCashWorkspaceQuery, bigCashWorkspaceRanges]);

  const loadReceiptBrowser = useCallback(async () => {
    const range = bigCashWorkspaceRanges.receipts ?? {};
    setReceiptBrowserData((current) => ({ ...current, loading: true, error: '' }));
    try {
      const result = await api.cash.getReceiptProofs({
        accountKey: receiptBrowserAccountKey,
        dateFrom: range.dateFrom,
        dateTo: range.dateTo,
        query: bigCashWorkspaceQuery,
        limit: 160,
      });
      setReceiptBrowserData({
        accounts: Array.isArray(result?.accounts) ? result.accounts : [],
        rows: Array.isArray(result?.rows) ? result.rows : [],
        total: Number(result?.total ?? 0),
        loading: false,
        error: '',
      });
    } catch (error) {
      setReceiptBrowserData((current) => ({
        ...current,
        loading: false,
        error: error?.message || 'No se pudieron cargar los comprobantes.',
      }));
    }
  }, [bigCashWorkspaceQuery, bigCashWorkspaceRanges, receiptBrowserAccountKey]);

  useEffect(() => {
    if (bigCashWorkspaceTab !== 'accounts') return undefined;
    const timer = window.setTimeout(() => { loadAccountLedger(); }, 180);
    return () => window.clearTimeout(timer);
  }, [bigCashWorkspaceTab, loadAccountLedger]);

  useEffect(() => {
    if (bigCashWorkspaceTab !== 'receipts') return undefined;
    const timer = window.setTimeout(() => { loadReceiptBrowser(); }, 180);
    return () => window.clearTimeout(timer);
  }, [bigCashWorkspaceTab, loadReceiptBrowser]);

  const loadPettySector = useCallback(async (sector, { append = false, offset = 0, filters = {} } = {}) => {
    const requestId = (pettySectorRequestRef.current[sector] ?? 0) + 1;
    pettySectorRequestRef.current[sector] = requestId;
    setPettySectorPages((current) => ({
      ...current,
      [sector]: { ...current[sector], loading: true, error: '' },
    }));
    try {
      const result = await api.cash.getPettySector({ sector, offset, limit: 80, channel: pettyChannel, ...filters });
      if (pettySectorRequestRef.current[sector] !== requestId) return;
      setPettySectorPages((current) => ({
        ...current,
        [sector]: {
          rows: append ? [...current[sector].rows, ...(result?.rows ?? [])] : (result?.rows ?? []),
          total: Number(result?.total ?? 0),
          hasMore: Boolean(result?.hasMore),
          loading: false,
          error: '',
        },
      }));
    } catch (sectorError) {
      if (pettySectorRequestRef.current[sector] !== requestId) return;
      setPettySectorPages((current) => ({
        ...current,
        [sector]: {
          ...current[sector],
          loading: false,
          error: sectorError?.message || 'No se pudo cargar esta sección.',
        },
      }));
    }
  }, [pettyChannel]);

  const loadPettyHistoryPage = useCallback(async ({ append = false, offset = 0, filters = {} } = {}) => {
    const requestId = (pettySectorRequestRef.current.history ?? 0) + 1;
    pettySectorRequestRef.current.history = requestId;
    setPettyHistoryLoading(true);
    setPettyHistoryError('');
    try {
      const pageSize = 80;
      let nextOffset = Math.max(0, Number(offset) || 0);
      let total = 0;
      let summary = null;
      let hasMore = true;
      const loadedRows = [];

      // El endpoint pagina Caja Chica en bloques de 80 para no enviar respuestas
      // pesadas. En el historial completo recorremos todas las paginas del filtro
      // para que la tabla y el reporte representen realmente todo el rango.
      while (hasMore) {
        const result = await api.cash.getPettySector({
          channel: pettyChannel,
          sector: 'history',
          offset: nextOffset,
          limit: pageSize,
          ...filters,
        });
        if (pettySectorRequestRef.current.history !== requestId) return;

        const pageRows = Array.isArray(result?.rows) ? result.rows : [];
        loadedRows.push(...pageRows);
        total = Number(result?.total ?? total ?? 0);
        summary = result?.summary ?? summary;
        hasMore = Boolean(result?.hasMore) && pageRows.length > 0;
        nextOffset += pageRows.length;
      }

      if (pettySectorRequestRef.current.history !== requestId) return;
      setPettyHistorySource((current) => (
        append ? [...(Array.isArray(current) ? current : []), ...loadedRows] : loadedRows
      ));
      setPettyHistoryMeta({
        total,
        hasMore: false,
        summary,
      });
    } catch (historyError) {
      if (pettySectorRequestRef.current.history !== requestId) return;
      if (!append) setPettyHistorySource([]);
      setPettyHistoryError(historyError?.message || 'No se pudo cargar el historial de Caja Chica.');
    } finally {
      if (pettySectorRequestRef.current.history === requestId) setPettyHistoryLoading(false);
    }
  }, [pettyChannel]);

  useEffect(() => {
    if (!isPettyView) return undefined;
    const timer = setTimeout(() => {
      const activeRange = pettyWorkspaceRanges[pettyWorkspaceTab] ?? {};
      if (pettyWorkspaceTab === 'expenses') {
        void loadPettySector('expenses', {
          filters: {
            category: pettyCashTypeFilter,
            query: pettyCashQuery,
            dateFrom: activeRange.dateFrom,
            dateTo: activeRange.dateTo,
          },
        });
        return;
      }
      void loadPettySector(pettyWorkspaceTab, {
        filters: { dateFrom: activeRange.dateFrom, dateTo: activeRange.dateTo },
      });
    }, pettyWorkspaceTab === 'expenses' && pettyCashQuery ? 250 : 0);
    return () => clearTimeout(timer);
  }, [activeModule, isPettyView, loadPettySector, pettyCashQuery, pettyCashTypeFilter, pettyWorkspaceRanges, pettyWorkspaceTab]);

  useEffect(() => {
    if (!isPettyHistoryOpen) return undefined;
    const timer = setTimeout(() => {
      void loadPettyHistoryPage({ filters: pettyHistoryFilters });
    }, pettyHistoryFilters.query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [isPettyHistoryOpen, loadPettyHistoryPage, pettyHistoryFilters]);

  const beginCashSubmit = () => {
    if (cashSubmitLockRef.current) return false;
    cashSubmitLockRef.current = true;
    setIsSubmittingCash(true);
    return true;
  };

  const endCashSubmit = () => {
    cashSubmitLockRef.current = false;
    setIsSubmittingCash(false);
  };

  const rentalById = useMemo(() => new Map(rentals.map((rental) => [rental.id, rental])), [rentals]);
  const personnelEmployees = useMemo(() => {
    const source = advancePersonnelOptions.length > 0
      ? advancePersonnelOptions
      : (personnelBundle?.employees ?? []);
    return source
      .filter((employee) => !employee?.deletedAt && String(employee?.status ?? 'active') !== 'inactive')
      .slice()
      .sort((a, b) => String(a?.fullName ?? '').localeCompare(String(b?.fullName ?? ''), 'es'));
  }, [advancePersonnelOptions, personnelBundle?.employees]);
  const filteredAdvanceEmployees = useMemo(() => {
    const query = normalizeText(advancePeopleQuery);
    if (!query) return personnelEmployees.slice(0, 8);
    return personnelEmployees
      .filter((employee) => {
        const haystack = [
          employee.fullName,
          employee.documentId,
          employee.employeeCode,
          employee.position,
          employee.department,
        ].map(normalizeText).join(' ');
        return haystack.includes(query);
      })
      .slice(0, 10);
  }, [advancePeopleQuery, personnelEmployees]);
  const contractByRentalId = useMemo(() => {
    const map = new Map();
    contracts.forEach((contract) => {
      if (contract?.rentalId) map.set(contract.rentalId, contract);
    });
    return map;
  }, [contracts]);
  const contractById = useMemo(() => new Map(contracts.map((contract) => [contract.id, contract])), [contracts]);
  const contractByOrderCode = useMemo(() => new Map(
    contracts
      .filter((contract) => contract?.orderCode)
      .map((contract) => [String(contract.orderCode), contract]),
  ), [contracts]);
  const contractByContractCode = useMemo(() => new Map(
    contracts
      .filter((contract) => getCommercialContractCode(contract?.contractCode))
      .map((contract) => [getCommercialContractCode(contract.contractCode), contract]),
  ), [contracts]);
  const receivableExcludedRentalIds = useMemo(() => {
    const isExcluded = createRentalReceivableExclusionMatcher(hiddenContracts, contracts);
    return new Set(rentals
      .filter(isExcluded)
      .map((rental) => String(rental?.id ?? rental?.rentalId ?? ''))
      .filter(Boolean),
    );
  }, [contracts, hiddenContracts, rentals]);

  const prepaidClientRows = useMemo(
    () => clients
      .filter((client) => Boolean(client?.prepaidEnabled) && !client?.deletedAt && !client?.mergedIntoClientId)
      .map((client) => {
        const movements = Array.isArray(client?.prepaidMovements) ? client.prepaidMovements.filter(row => !row.deletedAt) : [];
        const lastMovement = movements
          .slice()
          .sort((a, b) => new Date(b.createdAt ?? 0) - new Date(a.createdAt ?? 0))[0] ?? null;
        return {
          id: client.id,
          client,
          movements,
          name: client.name ?? client.companyName ?? 'Cliente VIP',
          phone: client.whatsapp ?? client.phone ?? '',
          balanceBs: Math.max(0, toNumber(client.prepaidBalanceBs)),
          depositedBs: Math.max(0, toNumber(client.prepaidTotalDepositedBs)),
          usedBs: Math.max(0, toNumber(client.prepaidTotalUsedBs)),
          lastMovement,
        };
      })
      .sort((a, b) => b.balanceBs - a.balanceBs || a.name.localeCompare(b.name, 'es')),
    [clients],
  );

  const prepaidLedgerRows = useMemo(
    () => prepaidClientRows
      .flatMap((entry) => entry.movements.map((movement) => {
        const rental = movement?.sourceType === 'rental'
          ? rentalById.get(String(movement.sourceId ?? ''))
          : null;
        const contract = rental?.contractId
          ? contractById.get(String(rental.contractId))
          : rental?.id
          ? contractByRentalId.get(rental.id)
          : null;
        return {
          id: movement.id ?? `${entry.id}-${movement.createdAt}-${movement.amountBs}`,
          client: entry.client,
          customerName: entry.name,
          movement,
          rental,
          contract,
          amountBs: toNumber(movement.amountBs),
          balanceAfterBs: toNumber(movement.balanceAfterBs),
          createdAt: movement.createdAt,
          description: movement.description ?? '',
          paymentMethodLabel: movement?.paymentMethod
            ? (movement.paymentMethod === 'qr' ? `QR${movement.paymentAccount ? ` - ${movement.paymentAccount}` : ''}` : movement.paymentMethod === 'transferencia' ? 'Transferencia' : 'Efectivo')
            : '',
          receiptCode: movement?.cashReceiptCode ?? '',
          reference: contract?.contractCode ?? rental?.contractCode ?? movement.orderCode ?? rental?.orderCode ?? '-',
          eventDate: contract?.eventDate ?? rental?.rentalDate ?? '',
        };
      }))
      .sort((a, b) => new Date(b.createdAt ?? 0) - new Date(a.createdAt ?? 0)),
    [contractById, contractByRentalId, prepaidClientRows, rentalById],
  );

  const prepaidChargeByRentalId = useMemo(() => {
    const map = new Map();
    prepaidLedgerRows.forEach((row) => {
      if (row.amountBs >= 0) return;
      const rentalId = String(row?.rental?.id ?? row?.movement?.sourceId ?? '').trim();
      if (!rentalId) return;
      map.set(rentalId, Number(((map.get(rentalId) ?? 0) + toNumber(row.movement?.serviceBs ?? Math.abs(toNumber(row.amountBs)))).toFixed(2)));
    });
    return map;
  }, [prepaidLedgerRows]);

  const getRentalReceivableBreakdown = useCallback((rental, contract = null) => {
    const storedPendingBs = Math.max(0, toNumber(rental?.payment?.pendingPaymentBs ?? rental?.totals?.pendingPaymentBs));
    const vipChargedBs = Math.max(0, toNumber(prepaidChargeByRentalId.get(String(rental?.id ?? ''))));
    const totalBs = Math.max(
      0,
      toNumber(rental?.totals?.totalBs),
      toNumber(contract?.totals?.totalBs ?? contract?.totalBs),
    );
    if (totalBs <= 0) {
      return {
        totalBs: 0, paidBs: 0, contractPendingBs: storedPendingBs, transportPendingBs: 0,
        damagePendingBs: 0, commercialPendingBs: storedPendingBs, totalPendingBs: storedPendingBs,
        status: storedPendingBs > 0.009 ? 'pending' : 'paid',
      };
    }
    const storedPrepaidBs = Math.max(
      0,
      toNumber(rental?.payment?.prepaidAppliedBs),
      toNumber(rental?.totals?.prepaidAppliedBs),
      toNumber(rental?.prepaidAppliedBs),
      toNumber(contract?.payment?.prepaidAppliedBs),
      toNumber(contract?.prepaidAppliedBs),
      vipChargedBs,
    );
    const storedPaidBs = Math.max(
      0,
      toNumber(rental?.payment?.paidAtRentalBs ?? rental?.totals?.paidAtRentalBs),
      toNumber(contract?.payment?.paidAtApprovalBs),
    );
    const effectiveStoredPaidBs = storedPaidBs + 0.01 >= storedPrepaidBs
      ? storedPaidBs
      : Number((storedPaidBs + vipChargedBs).toFixed(2));
    const ledgerPaidBs = getConfirmedContractLedgerPaidBs(contract, totalBs);
    return calculateReceivableBreakdown({
      rental,
      contract,
      confirmedCommercialPaidBs: Math.max(
        effectiveStoredPaidBs,
        Number((ledgerPaidBs + vipChargedBs).toFixed(2)),
      ),
    });
  }, [prepaidChargeByRentalId]);

  const totalPrepaidBalanceBs = useMemo(
    () => sumBy(prepaidClientRows, (row) => row.balanceBs),
    [prepaidClientRows],
  );
  const totalPrepaidUsedBs = useMemo(
    () => sumBy(prepaidClientRows, (row) => row.usedBs),
    [prepaidClientRows],
  );

  const transportContractOptions = useMemo(
    () => rentals
      .filter((rental) => !rental?.deletedAt && String(rental?.status ?? '').toLowerCase() !== 'cancelled')
      .map((rental) => {
        const contract = contractByRentalId.get(rental.id);
        const deliveryFeeBs = toNumber(rental?.deliveryFeeBs ?? rental?.totals?.deliveryFeeBs);
        return {
          rentalId: rental.id,
          contractId: rental.contractId ?? contract?.id ?? '',
          orderCode: rental.orderCode ?? rental.id,
          contractCode: rental.contractCode ?? contract?.contractCode ?? '',
          customerName: rental.customerName ?? 'Cliente',
          eventType: rental.eventType ?? contract?.eventType ?? '',
          deliveryFeeBs,
        };
      })
      .sort((a, b) => new Date(rentalById.get(b.rentalId)?.createdAt ?? 0) - new Date(rentalById.get(a.rentalId)?.createdAt ?? 0)),
    [contractByRentalId, rentalById, rentals],
  );

  const sortedMovements = useMemo(
    () => attachCashLedgerOrder(isDigitalPetty ? reflectDigitalContractCash(cashMovements) : cashMovements)
      .filter((movement) => !isArchivedAccountingRecord(movement))
      .slice()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    [cashMovements, isDigitalPetty],
  );

  const postedMovements = useMemo(
    () => sortedMovements.filter((movement) => !isVoidedCashMovement(movement)),
    [sortedMovements],
  );

  const postedMovementReferenceIndex = useMemo(() => {
    const byReference = new Map();
    postedMovements.forEach((movement) => {
      if (isVoidedCashMovement(movement)) return;
      const keys = [
        movement?.linkedRentalId,
        movement?.linkedContractId,
        movement?.linkedOrderCode,
        movement?.contractCode,
        movement?.reference,
        movement?.sourceId,
      ].map(normalizeText).filter(Boolean);
      [...new Set(keys)].forEach((key) => {
        const rows = byReference.get(key);
        if (rows) rows.push(movement);
        else byReference.set(key, [movement]);
      });
    });
    return byReference;
  }, [postedMovements]);

  const getIndexedMovements = useCallback((references = []) => {
    const found = new Set();
    references.map(normalizeText).filter(Boolean).forEach((key) => {
      (postedMovementReferenceIndex.get(key) ?? []).forEach((movement) => found.add(movement));
    });
    return [...found];
  }, [postedMovementReferenceIndex]);

  const sortedCashDebts = useMemo(
    () => cashDebts
      .filter((debt) => !isArchivedAccountingRecord(debt))
      .slice()
      .sort((a, b) => new Date(b.createdAt ?? b.debtDate ?? 0) - new Date(a.createdAt ?? a.debtDate ?? 0)),
    [cashDebts],
  );

  const pendingCashDebts = useMemo(
    () => sortedCashDebts.filter((debt) => normalizeCashDebtKind(debt?.debtKind ?? debt?.kind ?? debt?.category) === 'payable' && Number(debt?.balanceBs ?? debt?.amountBs ?? 0) > 0),
    [sortedCashDebts],
  );

  const normalizeSupplierLoanRow = useCallback((loan) => {
    const totalBs = toNumber(loan?.totals?.totalBs ?? loan?.totalBs);
    const contract = loan?.sourceContractId ? contractById.get(String(loan.sourceContractId)) : null;
    const rental = loan?.sourceRentalId ? rentalById.get(String(loan.sourceRentalId)) : null;
    const reference = contract?.contractCode ?? rental?.contractCode ?? loan?.sourceContractCode ?? '-';
    const items = Array.isArray(loan?.items) ? loan.items : [];
    const statusKey = normalizeText(loan?.status || 'programado');
    return {
      ...loan,
      totalBs,
      items,
      reference,
      linkedContractId: contract?.id ?? loan?.sourceContractId ?? rental?.contractId ?? null,
      customerName: contract?.customerName ?? rental?.customerName ?? '-',
      itemSummary: items.map((item) => `${item.quantity}x ${item.itemName}`).join(' | '),
      isPaid: ['liquidado', 'pagado', 'cerrado'].includes(statusKey),
      requestDate: loan?.requestDate || loan?.createdAt,
    };
  }, [contractById, rentalById]);

  const supplierLoanRows = useMemo(
    () => (supplierBundle?.loans ?? [])
      .filter((loan) => !loan?.deletedAt)
      .map(normalizeSupplierLoanRow)
      .sort((a, b) => Number(a.isPaid) - Number(b.isPaid) || new Date(b.createdAt ?? b.requestDate ?? 0) - new Date(a.createdAt ?? a.requestDate ?? 0)),
    [normalizeSupplierLoanRow, supplierBundle?.loans],
  );

  const pagedSupplierLoanRows = useMemo(
    () => pettySectorPages.suppliers.rows.map(normalizeSupplierLoanRow),
    [normalizeSupplierLoanRow, pettySectorPages.suppliers.rows],
  );

  const pendingSupplierLoanRows = useMemo(
    () => pagedSupplierLoanRows.filter((loan) => !loan.isPaid && loan.totalBs > 0),
    [pagedSupplierLoanRows],
  );

  const openSupplierLinkedContract = useCallback(async (loan) => {
    const contractId = loan?.linkedContractId ?? loan?.sourceContractId ?? null;
    const contractCode = loan?.reference && loan.reference !== '-' ? loan.reference : null;
    if (!contractId && !contractCode) return;
    try {
      const preview = await onPrintContractDocument?.({
        contractId,
        contractCode,
        rentalId: loan?.sourceRentalId ?? null,
        orderCode: loan?.sourceOrderCode ?? null,
      });
      if (!preview?.html) throw new Error('No se pudo generar la vista del contrato.');
      setSupplierContractPreview({ title: preview.title ?? `Contrato ${contractCode || ''}`.trim(), html: preview.html });
    } catch (error) {
      setCashActionError(error?.message || 'No se pudo abrir el contrato vinculado.');
    }
  }, [onPrintContractDocument]);

  const bigCashPositiveRows = useMemo(
    () => postedMovements.filter((movement) => isBigCash(movement) && !movement.isInternalTransfer && toNumber(movement.amountBs) > 0),
    [postedMovements],
  );

  const bigCashGuaranteeRows = useMemo(
    () => bigCashPositiveRows.filter(isGuaranteeMovement),
    [bigCashPositiveRows],
  );

  const bigCashIncomeRows = useMemo(
    () => bigCashPositiveRows.filter((movement) => !isGuaranteeMovement(movement) && !isOpeningCashMovement(movement)),
    [bigCashPositiveRows],
  );

  const pettyTransfersRows = useMemo(
    () => postedMovements.filter((movement) => isPettyCash(movement) && toNumber(movement.amountBs) > 0),
    [postedMovements],
  );

  const visiblePettyExpenseRows = useMemo(
    () => sortedMovements.filter((movement) => isPettyCash(movement) && !movement.isInternalTransfer && toNumber(movement.amountBs) < 0),
    [sortedMovements],
  );

  const bigCashMovementRows = useMemo(
    () => sortedMovements.filter((movement) => isBigCash(movement)),
    [sortedMovements],
  );

  const dayBigCashIncomeRows = useMemo(
    () => bigCashIncomeRows.filter((movement) => getDateKey(movement.createdAt) === selectedDate),
    [bigCashIncomeRows, selectedDate],
  );

  const dayBigIncomeBs = useMemo(
    () => sumBy(dayBigCashIncomeRows, (movement) => movement.amountBs),
    [dayBigCashIncomeRows],
  );

  const dayTransfersToPettyBs = useMemo(
    () => Math.abs(sumBy(pettyTransfersRows.filter((movement) => getDateKey(movement.createdAt) === selectedDate), (movement) => movement.amountBs)),
    [pettyTransfersRows, selectedDate],
  );

  const dayPettyExpensesRows = useMemo(
    () => visiblePettyExpenseRows.filter((movement) => getDateKey(movement.createdAt) === selectedDate),
    [visiblePettyExpenseRows, selectedDate],
  );

  const dayPettyExpenseBs = useMemo(
    () => Math.abs(sumBy(dayPettyExpensesRows.filter((movement) => !isVoidedCashMovement(movement)), (movement) => movement.amountBs)),
    [dayPettyExpensesRows],
  );

  const dayPettyOpeningBs = useMemo(() => {
    const openingRows = postedMovements.filter(
      (movement) => isPettyCash(movement)
        && String(movement.type ?? '').toLowerCase() === 'apertura'
        && getDateKey(movement.createdAt) === selectedDate,
    );
    return sumBy(openingRows, (movement) => movement.amountBs);
  }, [postedMovements, selectedDate]);

  const pettyLedgerThroughSelectedDate = useMemo(
    () => postedMovements.filter((movement) => (
      isPettyCash(movement)
      && getDateKey(movement.createdAt) <= selectedDate
    )),
    [postedMovements, selectedDate],
  );

  const pettyReceivedToDateBs = useMemo(
    () => sumBy(
      pettyLedgerThroughSelectedDate.filter((movement) => toNumber(movement.amountBs) > 0),
      (movement) => movement.amountBs,
    ),
    [pettyLedgerThroughSelectedDate],
  );

  const pettySpentToDateBs = useMemo(
    () => Math.abs(sumBy(
      pettyLedgerThroughSelectedDate.filter((movement) => toNumber(movement.amountBs) < 0),
      (movement) => movement.amountBs,
    )),
    [pettyLedgerThroughSelectedDate],
  );

  const pettyBalanceBeforeSelectedDateBs = useMemo(
    () => sumBy(
      postedMovements.filter((movement) => (
        isPettyCash(movement)
        && getDateKey(movement.createdAt) < selectedDate
      )),
      (movement) => movement.amountBs,
    ),
    [postedMovements, selectedDate],
  );

  const selectedDayPettyNetBs = Number((dayTransfersToPettyBs - dayPettyExpenseBs).toFixed(2));
  const selectedDayPettyClosingBs = Number((pettyBalanceBeforeSelectedDateBs + selectedDayPettyNetBs).toFixed(2));
  const pettyIncomeCountToDate = pettyLedgerThroughSelectedDate.filter((movement) => toNumber(movement.amountBs) > 0).length;
  const pettyExpenseCountToDate = pettyLedgerThroughSelectedDate.filter((movement) => toNumber(movement.amountBs) < 0).length;

  const bigCashBalanceBs = toNumber(cashSummary?.bigCashBalanceBs ?? 0);
  const pettyCashBalanceBs = isPettyView ? sumBy(postedMovements.filter(isPettyCash), row => row.amountBs) : toNumber(cashSummary?.pettyCashBalanceBs ?? 0);
  const selectedMonthKey = getMonthKey(`${selectedDate}T12:00:00`);
  const monthStartDate = getMonthStartInput(selectedDate);
  const currentUserName = currentUser?.fullName || currentUser?.name || currentUser?.username || 'Contabilidad';
  const fundTimeline = useMemo(() => buildBigCashFundTimeline(sortedMovements), [sortedMovements]);
  const fundHistoryRows = useMemo(() => postedMovements
    .filter(movement => isPettyView ? isPettyCash(movement) : isBigCash(movement))
    .filter((movement) => {
      const tag = normalizeText(movement?.accountingTag);
      const category = normalizeText(movement?.category);
      return ['big_cash_fund_in', 'petty_cash_fund_in', 'big_cash_fund_out', 'petty_cash_fund_out'].includes(tag)
        || category === 'ingreso_fondos' || category === 'entrega_fondos';
    })
    .map((movement) => ({
      ...movement,
      fundHistoryKind: (
        ['big_cash_fund_out', 'petty_cash_fund_out'].includes(normalizeText(movement?.accountingTag))
        || normalizeText(movement?.category) === 'entrega_fondos'
      ) ? 'out' : 'in',
    }))
    .sort((a, b) => new Date(b?.createdAt ?? 0) - new Date(a?.createdAt ?? 0)), [postedMovements, isPettyView]);
  const visibleFundHistoryRows = useMemo(() => (
    fundHistoryView === 'all'
      ? fundHistoryRows
      : fundHistoryRows.filter((movement) => movement.fundHistoryKind === fundHistoryView)
  ), [fundHistoryRows, fundHistoryView]);
  const canManageCash = canManageAccounting(currentUser);
  const bigCashPeriodRange = bigCashWorkspaceRanges.summary;
  const bigCashMovementRange = bigCashWorkspaceRanges.movements;
  const monthBigCashIncomeRows = useMemo(
    () => bigCashIncomeRows.filter((movement) => getMonthKey(movement.createdAt) === selectedMonthKey),
    [bigCashIncomeRows, selectedMonthKey],
  );
  const monthBigCashTransferRows = useMemo(
    () => pettyTransfersRows.filter((movement) => getMonthKey(movement.createdAt) === selectedMonthKey),
    [pettyTransfersRows, selectedMonthKey],
  );
  const monthTransportRevenueRows = useMemo(
    () => postedMovements.filter((movement) => {
      const dateKey = getDateKey(movement.createdAt);
      const matchesRange = (!bigCashPeriodRange.dateFrom || dateKey >= bigCashPeriodRange.dateFrom)
        && (!bigCashPeriodRange.dateTo || dateKey <= bigCashPeriodRange.dateTo);
      return matchesRange && (
          toNumber(movement?.transportRevenueBs) > 0
          ||
          String(movement?.accountingTag ?? '') === 'transport_revenue'
          || String(movement?.category ?? '').toLowerCase() === 'transporte_cobrado'
          || String(movement?.type ?? '').toLowerCase() === 'ingreso_transporte_cliente'
        );
    }),
    [bigCashPeriodRange, postedMovements],
  );
  const monthTransportExpenseRows = useMemo(
    () => postedMovements.filter((movement) => {
      const dateKey = getDateKey(movement.createdAt);
      const matchesRange = (!bigCashPeriodRange.dateFrom || dateKey >= bigCashPeriodRange.dateFrom)
        && (!bigCashPeriodRange.dateTo || dateKey <= bigCashPeriodRange.dateTo);
      return matchesRange
        && isPettyCash(movement)
        && toNumber(movement.amountBs) < 0
        && (
          toNumber(movement?.transportExpenseBs) > 0
          ||
          String(movement?.accountingTag ?? '') === 'transport_expense'
          || (
            Boolean(movement?.linkedRentalId || movement?.linkedOrderCode || movement?.linkedContractId)
            && ['movilidad', 'transporte'].includes(String(movement?.category ?? '').toLowerCase())
          ));
    }),
    [bigCashPeriodRange, postedMovements],
  );
  const monthTransportRevenueBs = useMemo(
    () => sumBy(monthTransportRevenueRows, (movement) => toNumber(movement.transportRevenueBs) > 0 ? movement.transportRevenueBs : movement.amountBs),
    [monthTransportRevenueRows],
  );
  const monthTransportExpenseBs = useMemo(
    () => sumBy(monthTransportExpenseRows, (movement) => toNumber(movement.transportExpenseBs) > 0 ? movement.transportExpenseBs : Math.abs(toNumber(movement.amountBs))),
    [monthTransportExpenseRows],
  );
  const monthTransportMarginBs = Number((monthTransportRevenueBs - monthTransportExpenseBs).toFixed(2));
  const getMovementReference = useCallback((movement) => {
    if (movement?.linkedRentalId) {
      const linkedRental = rentalById.get(movement.linkedRentalId);
      const linkedContract = contractByRentalId.get(movement.linkedRentalId);
      if (linkedContract?.contractCode) return linkedContract.contractCode;
      if (linkedRental?.contractCode) return linkedRental.contractCode;
      if (linkedRental?.orderCode) return linkedRental.orderCode;
    }
    if (movement?.linkedContractId) {
      const linkedContract = contractById.get(String(movement.linkedContractId));
      if (linkedContract?.contractCode) return linkedContract.contractCode;
    }
    if (movement?.contractCode) return movement.contractCode;
    if (movement?.linkedOrderCode) {
      const linkedContract = contractByOrderCode.get(String(movement.linkedOrderCode));
      if (linkedContract?.contractCode) return linkedContract.contractCode;
      return movement.linkedOrderCode;
    }
    const sourceId = String(movement?.sourceId ?? '').trim();
    if (!sourceId) return movement?.receipt || '-';
    const rental = rentalById.get(sourceId);
    const contract = contractByRentalId.get(sourceId);
    if (contract?.contractCode) return contract.contractCode;
    if (rental?.contractCode) return rental.contractCode;
    if (rental?.orderCode) return rental.orderCode;
    return movement?.receipt || sourceId;
  }, [contractById, contractByOrderCode, contractByRentalId, rentalById]);

  const getDailyCustomerName = useCallback((movement) => {
    const tag = normalizeText(movement?.accountingTag);
    const category = normalizeText(movement?.category);
    if (tag === 'big_cash_fund_out' || category === 'entrega_fondos') {
      return String(movement?.fundRecipientName ?? '').trim() || 'Entrega de fondos';
    }
    if (tag === 'big_cash_fund_in' || category === 'ingreso_fondos') return 'Fondo operativo';
    const directName = String(movement?.customerName ?? movement?.clientName ?? '').trim();
    if (directName) return directName;

    const linkedRental = movement?.linkedRentalId
      ? rentalById.get(String(movement.linkedRentalId))
      : null;
    const sourceId = String(movement?.sourceId ?? '').trim();
    const sourceRental = sourceId ? rentalById.get(sourceId) : null;
    const rental = linkedRental ?? sourceRental;

    const linkedContract = movement?.linkedContractId
      ? contractById.get(String(movement.linkedContractId))
      : null;
    const contractFromRental = rental?.id ? contractByRentalId.get(rental.id) : null;
    const contractFromOrder = movement?.linkedOrderCode
      ? contractByOrderCode.get(String(movement.linkedOrderCode))
      : null;
    const contractFromCode = movement?.contractCode
      ? contractByContractCode.get(getCommercialContractCode(movement.contractCode))
      : null;
    const contract = linkedContract ?? contractFromRental ?? contractFromOrder ?? contractFromCode;

    const resolved = String(
      contract?.customerName
      ?? rental?.customerName
      ?? movement?.client
      ?? '',
    ).trim();
    return resolved || '—';
  }, [contractByContractCode, contractById, contractByOrderCode, contractByRentalId, rentalById]);

  const getMovementUserLabel = useCallback((movement) => {
    const directUser = String(movement?.responsible || movement?.createdBy || '').trim();
    if (directUser && normalizeText(directUser) !== 'sistema') return directUser;

    const linkedRental = movement?.linkedRentalId ? rentalById.get(movement.linkedRentalId) : null;
    const linkedContract = movement?.linkedContractId
      ? contractById.get(movement.linkedContractId)
      : linkedRental
      ? contractByRentalId.get(linkedRental.id)
      : null;
    const primaryResponsible = Array.isArray(linkedContract?.responsibles) ? linkedContract.responsibles[0] : null;
    const resolved = String(
      primaryResponsible?.name
      ?? linkedContract?.createdByName
      ?? linkedRental?.createdByName
      ?? linkedContract?.createdBy
      ?? linkedRental?.createdBy
      ?? currentUserName
      ?? '',
    ).trim();
    return resolved && normalizeText(resolved) !== 'sistema' ? resolved : currentUserName;
  }, [contractById, contractByRentalId, currentUserName, rentalById]);

  const filteredBigCashRows = useMemo(() => {
    const text = bigCashQuery.trim().toLowerCase();
    return bigCashMovementRows.filter((movement) => {
      if (isVoidedCashMovement(movement)) return false;
      const dateKey = getDateKey(movement.createdAt);
      if (bigCashMovementRange.dateFrom && dateKey < bigCashMovementRange.dateFrom) return false;
      if (bigCashMovementRange.dateTo && dateKey > bigCashMovementRange.dateTo) return false;
      const amount = toNumber(movement.amountBs);
      const matchesType =
        bigCashTypeFilter === 'all'
        || (bigCashTypeFilter === 'income' && !movement.isInternalTransfer && amount > 0 && !isGuaranteeMovement(movement) && !isVoidedCashMovement(movement))
        || (bigCashTypeFilter === 'guarantee' && isGuaranteeMovement(movement) && !isVoidedCashMovement(movement))
        || (bigCashTypeFilter === 'transfer' && movement.isInternalTransfer && amount < 0 && !isVoidedCashMovement(movement));
      if (!matchesType) return false;
      if (!text) return true;
      return [
        movement.description,
        movement.receipt,
        movement.responsible,
        movement.createdBy,
        getMovementReference(movement),
      ].some((value) => String(value ?? '').toLowerCase().includes(text));
    });
  }, [bigCashMovementRange, bigCashMovementRows, bigCashQuery, bigCashTypeFilter, getMovementReference]);

  const voidedBigCashRows = useMemo(() => {
    const range = bigCashWorkspaceRanges.voided ?? {};
    const text = normalizeText(bigCashWorkspaceQuery);
    return bigCashMovementRows.filter((movement) => {
      if (!isVoidedCashMovement(movement)) return false;
      const dateKey = getDateKey(movement.createdAt);
      if (range.dateFrom && (!dateKey || dateKey < range.dateFrom)) return false;
      if (range.dateTo && (!dateKey || dateKey > range.dateTo)) return false;
      if (!text) return true;
      return normalizeText([
        movement.description,
        movement.receipt,
        movement.receiptCode,
        movement.responsible,
        movement.createdBy,
        movement.voidedBy,
        movement.voidReason,
        getMovementReference(movement),
      ].filter(Boolean).join(' ')).includes(text);
    });
  }, [bigCashMovementRows, bigCashWorkspaceQuery, bigCashWorkspaceRanges.voided, getMovementReference]);

  const dailyReportDate = bigCashWorkspaceRanges.daily?.dateFrom || getInputDate();
  const pettyViewRef = useRef(null);
  useEffect(() => {
    if (!isPettyView) return;
    const topbar = document.querySelector('.topbar');
    const updateOffset = () => {
      const position = topbar && getComputedStyle(topbar).position;
      const height = position === 'sticky' || position === 'fixed' ? topbar.getBoundingClientRect().height : 0;
      pettyViewRef.current?.style.setProperty('--petty-header-offset', `${height}px`);
    };
    updateOffset();
    const observer = new ResizeObserver(updateOffset);
    if (topbar) observer.observe(topbar);
    return () => observer.disconnect();
  }, [activeModule, isPettyView]);
  const [serverDailyReport, setServerDailyReport] = useState(null);
  const [serverDailyError, setServerDailyError] = useState('');
  const [serverDailyLoading, setServerDailyLoading] = useState(false);
  useEffect(() => {
    if (activeModule !== 'contabilidad_caja_grande' || bigCashWorkspaceTab !== 'daily') return;
    let cancelled = false;
    setServerDailyLoading(true); setServerDailyError('');
    api.cash.getDailyReport(dailyReportDate).then(result => {
      if (!cancelled) setServerDailyReport(result);
    }).catch(error => { if (!cancelled) setServerDailyError(error.message); })
      .finally(() => { if (!cancelled) setServerDailyLoading(false); });
    return () => { cancelled = true; };
  }, [activeModule, bigCashWorkspaceTab, dailyReportDate, cashMovements]);
  const activeDailyReport = serverDailyReport?.date === dailyReportDate ? serverDailyReport : null;
  const dailyGuaranteeApplications = useMemo(() => activeDailyReport?.guaranteeApplications
    ?? getDailyGuaranteeApplications(contracts, cashMovements, dailyReportDate), [activeDailyReport, contracts, cashMovements, dailyReportDate]);
  const dailyFundTimeline = useMemo(() => activeDailyReport ? {
    openingBalance: activeDailyReport.openingBalance,
    byMovementId: new Map(Object.entries(activeDailyReport.fundByMovementId)),
  } : buildBigCashFundTimeline(sortedMovements, {
    asOfDate: dailyReportDate < getCashBusinessDate() ? dailyReportDate : getCashBusinessDate(),
    reportDate: dailyReportDate,
  }), [activeDailyReport, sortedMovements, dailyReportDate]);
  const dailyReportRows = useMemo(() => (
    (activeDailyReport?.movements ?? bigCashMovementRows)
      .filter((movement) => (
        !isVoidedCashMovement(movement)
        && !isOpeningCashMovement(movement)
        && getCashEffectiveDate(movement) === dailyReportDate
        && Math.abs(toNumber(movement.amountBs)) > 0.0001
      ))
      .sort(compareCashLedgerOrder)
  ), [activeDailyReport, bigCashMovementRows, dailyReportDate]);

  const getDailyMovementNature = useCallback((movement) => {
    const amount = toNumber(movement?.amountBs);
    const tag = normalizeText(movement?.accountingTag);
    const category = normalizeText(movement?.category);
    const type = normalizeText(movement?.type);
    const target = normalizeText(movement?.collectionTarget);

    if (amount > 0) {
      if (tag === 'big_cash_fund_in' || category === 'ingreso_fondos') {
        return { key: 'fund_in', label: 'Ingreso de fondos' };
      }
      if (isGuaranteeMovement(movement) || tag === 'validated_guarantee' || tag === 'contract_guarantee' || target === 'guarantee') {
        return { key: 'guarantee', label: 'Garantías recibidas' };
      }
      if (tag === 'contract_extra_collection' || category === 'cobro_extra_contrato' || target === 'extra') {
        return { key: 'extra', label: 'Cobros extra' };
      }
      if (tag === 'contract_damage_collection' || category.includes('danos_faltantes') || target === 'damage') {
        return { key: 'damage', label: 'Daños y faltantes cobrados' };
      }
      if (tag === 'transport_revenue' || category === 'transporte_cobrado' || type === 'ingreso_transporte_cliente' || target === 'transport') {
        return { key: 'transport', label: 'Transporte cobrado' };
      }
      if (tag === 'contract_deposit_receipt' || category === 'abono_contrato' || target === 'balance') {
        return { key: 'deposit', label: 'Abonos / anticipos' };
      }
      if ([
        'initial_rental_payment',
        'contract_items_collection',
        'contract_economic_collection',
        'contract_extra_collection',
        'contract_mixed_collection',
      ].includes(tag) || category.includes('cobro_contrato') || category.includes('cobro_items_contrato') || target === 'rental' || target === 'mixed') {
        return { key: 'rental', label: 'Alquileres / contratos' };
      }
      if (type === 'ingreso_manual' || category === 'ingreso_manual') {
        return { key: 'manual_income', label: 'Ingresos manuales' };
      }
      return { key: 'other_income', label: 'Otros ingresos' };
    }

    if (tag === 'big_cash_fund_out' || category === 'entrega_fondos') {
      return { key: 'fund_out', label: 'Entrega de fondos' };
    }
    if (isConfirmedGuaranteeReturnMovement(movement)) {
      return { key: 'guarantee_refund', label: 'Devoluciones de garantía' };
    }
    if (movement?.isInternalTransfer || type === 'transferencia_salida_caja_chica' || category === 'reposicion_caja_chica') {
      return { key: 'petty_transfer', label: 'Reposición Caja Chica' };
    }
    if (tag === 'transport_expense' || category.includes('transporte')) {
      return { key: 'transport_expense', label: 'Gastos de transporte' };
    }
    if (type === 'egreso_manual') {
      return { key: 'manual_out', label: 'Egresos manuales' };
    }
    return { key: 'other_out', label: 'Otros egresos' };
  }, []);

  const dailyTableRows = useMemo(() => dailyReportRows.map((movement) => ({
    ...buildDailyCashRow(movement, {
      hour: getHourLabel(resolveCashMovementTimestamp(movement)),
      customer: getDailyCustomerName(movement),
      nature: getDailyMovementNature(movement),
      reference: getMovementReference(movement),
      method: getPaymentMethodLabel(movement),
      user: getMovementUserLabel(movement),
    }, dailyFundTimeline.byMovementId.get(String(movement?.id ?? ''))),
    movement,
  })), [dailyReportRows, dailyFundTimeline, getDailyCustomerName, getDailyMovementNature, getMovementReference, getMovementUserLabel]);
  const visibleDailyTableRows = useMemo(() => filterDailyCashRows(dailyTableRows, dailyColumnFilters), [dailyTableRows, dailyColumnFilters]);

  const periodBigCashRows = useMemo(
    () => bigCashMovementRows.filter((movement) => {
      const dateKey = getDateKey(movement.createdAt);
      return (!bigCashPeriodRange.dateFrom || dateKey >= bigCashPeriodRange.dateFrom)
        && (!bigCashPeriodRange.dateTo || dateKey <= bigCashPeriodRange.dateTo)
        && !isVoidedCashMovement(movement);
    }),
    [bigCashMovementRows, bigCashPeriodRange],
  );

  const periodBigCashTransactionRows = useMemo(
    () => periodBigCashRows.filter((movement) => !isOpeningCashMovement(movement)),
    [periodBigCashRows],
  );

  const periodBigCashCollectedBs = useMemo(
    () => sumBy(periodBigCashTransactionRows.filter((movement) => toNumber(movement.amountBs) > 0), (movement) => movement.amountBs),
    [periodBigCashTransactionRows],
  );

  const periodBigCashOutBs = useMemo(
    () => Math.abs(sumBy(periodBigCashTransactionRows.filter((movement) => toNumber(movement.amountBs) < 0 || movement.isInternalTransfer), (movement) => movement.amountBs)),
    [periodBigCashTransactionRows],
  );

  const periodOperationalIncomeBs = useMemo(
    () => sumBy(
      periodBigCashTransactionRows.filter((movement) => toNumber(movement.amountBs) > 0 && !isGuaranteeMovement(movement)),
      (movement) => movement.amountBs,
    ),
    [periodBigCashTransactionRows],
  );

  const periodGuaranteeIncomeBs = useMemo(
    () => sumBy(
      periodBigCashTransactionRows.filter((movement) => toNumber(movement.amountBs) > 0 && isGuaranteeMovement(movement)),
      (movement) => movement.amountBs,
    ),
    [periodBigCashTransactionRows],
  );

  const periodBigCashNetBs = Number((periodBigCashCollectedBs - periodBigCashOutBs).toFixed(2));

  const periodPaymentMethodRows = useMemo(() => {
    const summary = new Map();
    periodBigCashTransactionRows.forEach((movement) => {
      const methodKey = normalizePaymentMethod(movement.paymentMethod);
      const account = methodKey === 'qr' ? String(movement?.paymentAccount ?? '').trim() : '';
      const summaryKey = `${methodKey}::${normalizeText(account)}`;
      const meta = getPaymentMethodMeta(movement.paymentMethod);
      const current = summary.get(summaryKey) ?? {
        key: summaryKey,
        methodKey,
        account,
        ...meta,
        collectedBs: 0,
        outBs: 0,
        count: 0,
      };
      const amount = toNumber(movement.amountBs);
      if (amount > 0) current.collectedBs += amount;
      if (amount < 0 || movement.isInternalTransfer) current.outBs += Math.abs(amount);
      current.count += 1;
      summary.set(summaryKey, current);
    });
    const methodOrder = ['efectivo', 'qr', 'transferencia', 'sin_metodo'];
    return [...summary.values()]
      .sort((a, b) => {
        const aOrder = methodOrder.indexOf(a.methodKey);
        const bOrder = methodOrder.indexOf(b.methodKey);
        return (aOrder < 0 ? methodOrder.length : aOrder) - (bOrder < 0 ? methodOrder.length : bOrder);
      })
      .map((entry) => ({
        ...entry,
        collectedBs: Number(entry.collectedBs.toFixed(2)),
        outBs: Number(entry.outBs.toFixed(2)),
        netBs: Number((entry.collectedBs - entry.outBs).toFixed(2)),
      }));
  }, [periodBigCashTransactionRows]);

  const visiblePaymentChannelRows = periodPaymentMethodRows;

  const getPettyExpenseCategory = useCallback(movement => resolvePettyExpenseCategory(movement, customPettyCategories), [customPettyCategories]);

  const personnelAdvanceRows = useMemo(
    () => visiblePettyExpenseRows
      .filter((movement) => !isVoidedCashMovement(movement))
      .filter((movement) => {
        const category = normalizeText(movement?.category);
        const tag = normalizeText(movement?.accountingTag);
        return (!category.startsWith('petty_custom_') && category.includes('adelanto')) || tag === 'personnel_advance';
      })
      .sort((a, b) => new Date(b.createdAt ?? 0) - new Date(a.createdAt ?? 0)),
    [visiblePettyExpenseRows],
  );

  const getPettyCashRegisteredByForMovement = useCallback((movement) => {
    const cleanName = (value) => {
      const name = String(value ?? '').trim();
      return name && normalizeText(name) !== 'sistema' ? name : '';
    };
    const movementSessionId = String(movement?.sessionId ?? '').trim();
    const movementDateKey = getDateKey(movement?.createdAt);
    const movementTime = new Date(movement?.createdAt ?? 0).getTime();

    const sessionById = cashSessions.find((session) => (
      !isArchivedAccountingRecord(session)
      && String(session?.id ?? '').trim() === movementSessionId
    ));
    const sessionByIdName = cleanName(sessionById?.openedBy || sessionById?.createdBy || sessionById?.responsible);
    if (sessionByIdName) return sessionByIdName;

    const sessionByTime = cashSessions.find((session) => {
      if (isArchivedAccountingRecord(session)) return false;
      const openedAt = new Date(session?.openedAt ?? session?.createdAt ?? 0).getTime();
      const closedAt = session?.closedAt ? new Date(session.closedAt).getTime() : Number.POSITIVE_INFINITY;
      return Number.isFinite(movementTime)
        && Number.isFinite(openedAt)
        && movementTime >= openedAt
        && movementTime <= closedAt;
    });
    const sessionByTimeName = cleanName(sessionByTime?.openedBy || sessionByTime?.createdBy || sessionByTime?.responsible);
    if (sessionByTimeName) return sessionByTimeName;

    const sameDayOpening = postedMovements.find((entry) => (
      isPettyCash(entry)
      && String(entry?.type ?? '').toLowerCase() === 'apertura'
      && getDateKey(entry?.createdAt) === movementDateKey
    ));
    const sameDayOpeningName = cleanName(sameDayOpening?.responsible || sameDayOpening?.createdBy);
    if (sameDayOpeningName) return sameDayOpeningName;

    const sameDayReposition = pettyTransfersRows.find((entry) => getDateKey(entry?.createdAt) === movementDateKey);
    return cleanName(sameDayReposition?.responsible || sameDayReposition?.createdBy);
  }, [cashSessions, pettyTransfersRows, postedMovements]);

  const getPersonnelAdvanceRegisteredBy = useCallback((movement) => {
    const creator = String(movement?.createdByName ?? movement?.userName ?? movement?.createdBy ?? '').trim();
    const worker = String(movement?.responsible ?? '').trim();
    const pettyRegisteredBy = getPettyCashRegisteredByForMovement(movement);
    if (pettyRegisteredBy) return pettyRegisteredBy;
    if (creator && normalizeText(creator) !== normalizeText(worker)) return creator;
    return creator || currentUserName || '-';
  }, [currentUserName, getPettyCashRegisteredByForMovement]);

  const selectedDayAdvanceRows = useMemo(
    () => personnelAdvanceRows.filter((movement) => getDateKey(movement.createdAt) === selectedDate),
    [personnelAdvanceRows, selectedDate],
  );

  const selectedDayAdvanceBs = useMemo(
    () => Math.abs(sumBy(selectedDayAdvanceRows, (movement) => movement.amountBs)),
    [selectedDayAdvanceRows],
  );
  const pettyPrefetchRef = useRef(null);
  const pettyAppendLockRef = useRef(false);
  const pagedPettyExpenseRows = useMemo(() => pettySectorPages.expenses.rows.slice().sort(compareCashLedgerOrder), [pettySectorPages.expenses.rows]);
  useEffect(() => {
    const expenses = pettySectorPages.expenses;
    if (!isPettyView || isDigitalPetty || pettyWorkspaceTab !== 'expenses' || isPettyHistoryOpen || expenses.loading || expenses.error || !expenses.hasMore || !pettyPrefetchRef.current) return undefined;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting) || pettyAppendLockRef.current) return;
      pettyAppendLockRef.current = true;
      observer.disconnect();
      void loadPettySector('expenses', { append: true, offset: pagedPettyExpenseRows.length,
        filters: { ...pettyWorkspaceRanges.expenses, category: pettyCashTypeFilter, query: pettyCashQuery },
      }).finally(() => { pettyAppendLockRef.current = false; });
    });
    observer.observe(pettyPrefetchRef.current);
    return () => observer.disconnect();
  }, [isPettyView, isDigitalPetty, pettyWorkspaceTab, isPettyHistoryOpen, pettySectorPages.expenses, pagedPettyExpenseRows.length, loadPettySector, pettyWorkspaceRanges.expenses, pettyCashTypeFilter, pettyCashQuery]);
  const digitalLedger = useMemo(() => buildDigitalBankLedger(sortedMovements.map(row => ({ ...row,
    categoryClass: getPettyExpenseCategory(row).className,
    categoryLabel: getPettyExpenseCategory(row).label,
    customerLabel: getDailyCustomerName(row), referenceLabel: getMovementReference(row),
  })), { bank: digitalBank, ...pettyWorkspaceRanges.expenses, query: pettyCashQuery, category: pettyCashTypeFilter }),
  [sortedMovements, digitalBank, pettyWorkspaceRanges.expenses, pettyCashQuery, pettyCashTypeFilter, getPettyExpenseCategory, getDailyCustomerName, getMovementReference]);
  const pagedPersonnelAdvanceRows = pettySectorPages.advances.rows;
  const pagedCashDebts = pettySectorPages.debts.rows;

  const pettyHistoryRows = useMemo(() => {
    const rows = [];
    const sourceMovements = Array.isArray(pettyHistorySource) ? pettyHistorySource : sortedMovements;

    sourceMovements.forEach((movement) => {
      if (!isPettyCash(movement)) return;
      const amount = toNumber(movement.amountBs);
      const type = String(movement.type ?? '').toLowerCase();
      const isOpening = type === 'apertura' && amount >= 0;
      const isReposition = amount > 0;
      const isExpense = !movement.isInternalTransfer && amount < 0;

      if (!isOpening && !isReposition && !isExpense) return;

      const category = isExpense ? getPettyExpenseCategory(movement) : { label: isOpening ? 'Apertura' : 'Ingreso de fondos', className: 'reposition' };
      rows.push({
        ...movement,
        historyKind: isExpense ? 'expense' : 'reposition',
        historyLabel: isExpense ? 'Gasto' : isOpening ? 'Apertura' : 'Ingreso de fondos',
        historyAmountBs: Math.abs(amount),
        historySignedBs: isExpense ? -Math.abs(amount) : Math.abs(amount),
        historyCategory: category,
        historyReference: getMovementReference(movement),
      });
    });

    return rows.sort((a, b) => compareCashLedgerOrder(b, a));
  }, [getMovementReference, getPettyExpenseCategory, pettyHistorySource, sortedMovements]);

  const filteredPettyHistoryRows = pettyHistoryRows;

  const clientPettyHistorySummary = useMemo(() => summarizePettyCashHistory(filteredPettyHistoryRows), [filteredPettyHistoryRows]);
  const pettyHistorySummary = pettyHistoryMeta.summary ?? clientPettyHistorySummary;

  const getRentalContract = useCallback((rental) => (
    contractByRentalId.get(rental?.id)
    ?? contractById.get(rental?.contractId)
    ?? contractByOrderCode.get(String(rental?.orderCode ?? ''))
    ?? contractByContractCode.get(getCommercialContractCode(rental?.contractCode))
    ?? null
  ), [contractByContractCode, contractById, contractByOrderCode, contractByRentalId]);

  const getRentalResponsibleName = useCallback((rental, contract = null) => {
    const primaryResponsible = Array.isArray(contract?.responsibles) ? contract.responsibles[0] : null;
    return String(
      primaryResponsible?.name
      ?? contract?.responsibleName
      ?? contract?.createdByName
      ?? rental?.createdByName
      ?? rental?.responsibleName
      ?? rental?.createdBy
      ?? '-',
    ).trim() || '-';
  }, []);

  const getRentalGuaranteeInfo = useCallback((rental, contract = null) => {
    const declaredBs = toNumber(
      rental?.guaranteeDeclaredBs
      ?? rental?.guarantee?.amountBs
      ?? contract?.totals?.guaranteeBs
      ?? rental?.depositBs,
    );
    const storedDepositBs = toNumber(rental?.depositBs);
    const storedValidatedBs = toNumber(rental?.guarantee?.validatedBs);
    const storedValidation = getStoredGuaranteeValidation({ rental, contract, declaredBs });
    const statuses = [
      rental?.guarantee?.status,
      rental?.payment?.guaranteeStatus,
      contract?.guarantee?.status,
      contract?.payment?.guaranteeStatus,
    ].map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean);
    const hasExplicitUnvalidatedStatus = statuses.includes('no_validado');
    const isValidated = storedValidation.isValidated
      || (!hasExplicitUnvalidatedStatus && storedDepositBs > 0);
    const validatedBs = isValidated
      ? Math.max(0, storedValidation.validatedBs, storedDepositBs, storedValidatedBs, declaredBs)
      : 0;
    return {
      declaredBs,
      validatedBs,
      unvalidatedBs: isValidated ? 0 : declaredBs,
      status: isValidated ? 'validado' : 'no_validado',
      isValidated,
    };
  }, []);

  const regularGuaranteeLifecycleRows = useMemo(() => {
    if (!needsGuaranteeDetail) return [];
    return rentals
    .filter((rental) => !rental?.deletedAt)
    .map((rental) => {
      const contract = getRentalContract(rental);
      const guaranteeInfo = getRentalGuaranteeInfo(rental, contract);
      const guaranteeBs = guaranteeInfo.declaredBs;
      const status = String(rental?.status ?? '').toLowerCase();
      const isReturned = status === 'returned';
      if (!['active', 'returned'].includes(status)) return null;
      if (guaranteeBs <= 0) return null;

      const referenceKeys = new Set([
        rental?.id,
        rental?.orderCode,
        rental?.contractCode,
        contract?.id,
        contract?.contractCode,
        contract?.orderCode,
      ].map(normalizeText).filter(Boolean));
      const linkedContractMovements = getIndexedMovements([...referenceKeys])
        .sort((a, b) => new Date(a?.createdAt ?? 0) - new Date(b?.createdAt ?? 0));
      const linkedGuaranteePaymentMovements = linkedContractMovements.filter((movement) => (
        isGuaranteeMovement(movement) || toNumber(movement?.guaranteeAllocationBs) > 0
      ));
      const contractReferences = {
        contractIds: [contract?.id, rental?.contractId],
        rentalIds: [rental?.id, contract?.rentalId],
        contractCodes: [contract?.contractCode, rental?.contractCode],
        orderCodes: [contract?.orderCode, rental?.orderCode],
        createdAtMs: new Date(
          contract?.approvedAt ?? contract?.contractDate ?? contract?.createdAt ?? rental?.createdAt ?? 0,
        ).getTime(),
      };
      const refundMovements = linkedContractMovements
        .filter((movement) => isConfirmedGuaranteeReturnMovement(movement))
        .filter((movement) => cashMovementMatchesContractReferences(movement, contractReferences))
        .sort((left, right) => new Date(left?.createdAt ?? 0) - new Date(right?.createdAt ?? 0));
      const ledgerGuaranteeEvidence = getGuaranteeLedgerEvidence(contract);
      const explicitlyAppliedGuaranteeBs = Math.max(
        ledgerGuaranteeEvidence.appliedBs,
        toNumber(rental?.returnSettlement?.discountCoveredByDepositBs),
        toNumber(rental?.returnSettlement?.guaranteeAppliedBs),
        toNumber(rental?.guarantee?.appliedBs),
        toNumber(contract?.guarantee?.appliedBs),
      );
      const cashRefundedBs = sumBy(refundMovements, (movement) => Math.abs(toNumber(movement?.amountBs)));
      const refundedBs = Math.max(cashRefundedBs, ledgerGuaranteeEvidence.refundedBs);
      const guaranteePaymentEvidence = [
        ...linkedGuaranteePaymentMovements,
        ...ledgerGuaranteeEvidence.paymentEntries,
      ];
      const refundEvidence = [
        ...refundMovements,
        ...ledgerGuaranteeEvidence.refundEntries,
      ].sort((left, right) => new Date(left?.createdAt ?? 0) - new Date(right?.createdAt ?? 0));
      const paidMethodLabels = [...new Set(guaranteePaymentEvidence
        .map((movement) => getPaymentMethodLabel(movement))
        .filter(Boolean))];
      const paymentReceiptCodes = [...new Set(guaranteePaymentEvidence
        .map((movement) => String(movement?.receiptCode ?? movement?.receipt ?? movement?.cashReceiptCode ?? '').trim())
        .filter(Boolean))];
      const paymentRegisteredByNames = [...new Set(guaranteePaymentEvidence
        .map((movement) => String(movement?.createdByName ?? movement?.createdBy ?? movement?.responsible ?? movement?.editedByName ?? '').trim())
        .filter(Boolean))];
      const fallbackMethod = rental?.guarantee?.paymentMethod
        ?? rental?.payment?.guaranteePaymentMethod
        ?? contract?.guarantee?.paymentMethod
        ?? contract?.payment?.guaranteePaymentMethod
        ?? '';
      const fallbackAccount = rental?.guarantee?.paymentAccount
        ?? rental?.payment?.guaranteePaymentAccount
        ?? contract?.guarantee?.paymentAccount
        ?? contract?.payment?.guaranteePaymentAccount
        ?? '';
      const paymentMethodLabel = paidMethodLabels.length
        ? paidMethodLabels.join(' + ')
        : fallbackMethod
          ? getPaymentMethodLabel({ paymentMethod: fallbackMethod, paymentAccount: fallbackAccount })
          : 'Sin método';
      const refundDefaultMethod = normalizePaymentMethod(guaranteePaymentEvidence[0]?.paymentMethod ?? fallbackMethod);
      const refundDefaultAccount = String(guaranteePaymentEvidence[0]?.paymentAccount ?? fallbackAccount ?? '').trim();

      const totalBs = Math.max(0, toNumber(rental?.totals?.totalBs ?? contract?.totals?.totalBs));
      const prepaidAppliedBs = Math.max(0, toNumber(rental?.payment?.prepaidAppliedBs ?? rental?.prepaidAppliedBs ?? contract?.payment?.prepaidAppliedBs ?? contract?.prepaidAppliedBs));
      const storedPaidBs = Math.max(0, toNumber(rental?.payment?.paidAtRentalBs ?? rental?.totals?.paidAtRentalBs ?? contract?.payment?.paidAtApprovalBs));
      const effectivePaidBs = storedPaidBs + 0.01 >= prepaidAppliedBs ? storedPaidBs : storedPaidBs + prepaidAppliedBs;
      const confirmedLedgerPaidBs = getConfirmedContractLedgerPaidBs(contract, totalBs);
      const currentOutstandingRentalBs = Math.max(
        0,
        Number((totalBs - Math.max(effectivePaidBs, confirmedLedgerPaidBs)).toFixed(2)),
      );
      const clientPenaltyBs = Math.max(0, Number((Array.isArray(rental?.returnReport) ? rental.returnReport : []).reduce((sum, line) => {
        const owner = normalizeText(line?.chargeOwner);
        if (owner === 'transporte' || owner === 'lavado') return sum;
        return sum + Math.max(0, toNumber(line?.penaltyBs ?? (toNumber(line?.damagedFeeBs) + toNumber(line?.missingFeeBs))));
      }, 0).toFixed(2)));
      const collectedDamageBs = Math.max(0, Number(linkedContractMovements.reduce((sum, movement) => {
        if (isVoidedCashMovement(movement)) return sum;
        const sameReference = [movement?.linkedRentalId, movement?.linkedContractId, movement?.linkedOrderCode, movement?.sourceId]
          .map(normalizeText)
          .some((key) => key && referenceKeys.has(key));
        if (!sameReference) return sum;
        const breakdown = Array.isArray(movement?.collectionBreakdown) ? movement.collectionBreakdown : [];
        const breakdownDamage = breakdown
          .filter((entry) => normalizeText(entry?.target) === 'damage')
          .reduce((subtotal, entry) => subtotal + Math.max(0, toNumber(entry?.amountBs)), 0);
        if (breakdownDamage > 0) return sum + breakdownDamage;
        const storedDamage = Math.max(0, toNumber(movement?.damageCollectedBs));
        if (storedDamage > 0) return sum + storedDamage;
        const targetText = normalizeText([movement?.collectionTarget, movement?.category, movement?.accountingTag, movement?.type].join(' '));
        return /(damage|dano|faltante)/.test(targetText) ? sum + Math.max(0, toNumber(movement?.amountBs)) : sum;
      }, 0).toFixed(2)));
      const pendingDamageBs = Math.max(
        0,
        Number((clientPenaltyBs - collectedDamageBs - explicitlyAppliedGuaranteeBs).toFixed(2)),
      );
      const cashGuaranteePaidBs = calculateGuaranteePaidEvidence(
        linkedContractMovements,
        isGuaranteeMovement,
      );
      const guaranteePaidBs = Math.max(
        cashGuaranteePaidBs,
        ledgerGuaranteeEvidence.paidBs,
        guaranteeInfo.isValidated ? guaranteeInfo.validatedBs : 0,
      );
      const guaranteeUnpaidBs = Math.max(0, Number((guaranteeBs - guaranteePaidBs).toFixed(2)));
      const appliedBs = Math.min(guaranteePaidBs, explicitlyAppliedGuaranteeBs);
      const guaranteeSettlement = calculateGuaranteeSettlement({
        paidBs: guaranteePaidBs,
        appliedBs,
        refundedBs,
      });
      const refundableBs = guaranteeSettlement.pendingRefundBs;
      const refundPaymentMethods = [...new Set(refundEvidence.map(getPaymentMethodLabel).filter(Boolean))];
      const receiptCodes = [...new Set(refundEvidence
        .map((movement) => String(movement?.receiptCode ?? movement?.receipt ?? movement?.cashReceiptCode ?? '').trim())
        .filter(Boolean))];
      const registeredByNames = [...new Set(refundEvidence
        .map((movement) => String(movement?.createdByName ?? movement?.createdBy ?? movement?.responsible ?? movement?.editedByName ?? '').trim())
        .filter(Boolean))];
      const resolutionEvidence = [
        ...refundEvidence,
        ...ledgerGuaranteeEvidence.applicationEntries,
      ].sort((left, right) => new Date(left?.createdAt ?? 0) - new Date(right?.createdAt ?? 0));
      const lastResolutionMovement = resolutionEvidence.at(-1);

      return {
        id: rental.id,
        rentalId: rental.id,
        contractId: contract?.id ?? rental?.contractId ?? '',
        orderCode: rental.orderCode ?? '',
        contractCode: contract?.contractCode ?? rental?.contractCode ?? rental?.orderCode ?? rental.id,
        customerName: rental.customerName ?? contract?.customerName ?? 'Cliente',
        responsibleName: getRentalResponsibleName(rental, contract),
        eventDate: rental.eventDate ?? contract?.eventDate ?? rental.deliveryDate ?? rental.createdAt,
        amountBs: refundableBs,
        declaredBs: guaranteeInfo.declaredBs,
        guaranteePaidBs,
        validatedBs: refundableBs,
        appliedBs: guaranteeSettlement.appliedBs,
        refundedBs: guaranteeSettlement.refundedBs,
        refundableBs,
        unvalidatedBs: guaranteeUnpaidBs,
        currentOutstandingRentalBs,
        pendingDamageBs,
        paymentMethodLabel,
        refundDefaultMethod: ['efectivo', 'qr', 'transferencia'].includes(refundDefaultMethod) ? refundDefaultMethod : 'efectivo',
        refundDefaultAccount,
        guaranteeStatus: guaranteeInfo.status,
        isMoneyHeld: refundableBs > 0,
        isReadyToReturn: isReturned && refundableBs > 0,
        isPartiallyRefunded: guaranteeSettlement.isPartiallyRefunded,
        isFullyResolved: guaranteeSettlement.isFullyResolved,
        returnedAt: lastResolutionMovement?.receiptIssuedAt ?? lastResolutionMovement?.createdAt ?? rental?.returnedAt,
        refundPaymentMethodLabel: refundPaymentMethods.join(' + ') || 'Sin método',
        paymentReceiptCodes: paymentReceiptCodes.join(', '),
        paymentRegisteredBy: paymentRegisteredByNames.join(', ') || '-',
        receiptCodes: receiptCodes.join(', '),
        registeredBy: registeredByNames.join(', ') || '-',
        refundMovements: refundEvidence,
        statusLabel: guaranteeUnpaidBs > 0.009
          ? guaranteePaidBs > 0.009 ? 'Pago parcial' : 'Falta pagar'
          : isReturned
            ? guaranteeSettlement.isPartiallyRefunded ? 'Devolución parcial' : refundableBs > 0 ? 'Lista para devolver' : 'Liquidada'
            : 'En custodia',
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.isReadyToReturn) - Number(a.isReadyToReturn) || new Date(b.eventDate ?? 0) - new Date(a.eventDate ?? 0));
  }, [getIndexedMovements, getRentalContract, getRentalGuaranteeInfo, getRentalResponsibleName, needsGuaranteeDetail, rentals]);

  const legacyGuaranteeLifecycleRows = useMemo(() => {
    if (!needsGuaranteeDetail) return [];
    return legacyReceivableRows
    .map((row) => {
      const contractCode = getCommercialContractCode(row?.contractCode);
      if (!contractCode) return null;
      const pendingBs = Math.max(0, toNumber(row?.guaranteePendingBs));
      const heldBs = Math.max(0, toNumber(row?.guaranteeHeldBs));
      const refundedBs = Math.max(0, toNumber(row?.guaranteeRefundedBs));
      const refundableBs = Math.max(0, toNumber(row?.refundableGuaranteeBs));
      if (pendingBs <= 0.009 && heldBs <= 0.009 && refundedBs <= 0.009 && refundableBs <= 0.009) return null;
      const isReadyToReturn = toNumber(row?.pendingUnits) <= 0 && refundableBs > 0.009;
      return {
        id: `legacy-guarantee-${row.id}`,
        legacyId: row.id,
        isLegacy: true,
        legacySource: row,
        rentalId: '',
        contractId: row.id,
        orderCode: '',
        contractCode,
        customerName: row.customerName || 'Cliente',
        responsibleName: row.responsibleName || 'Sin responsable',
        eventDate: row.contractDate,
        amountBs: refundableBs,
        declaredBs: Number((pendingBs + heldBs + refundedBs).toFixed(2)),
        guaranteePaidBs: Number((heldBs + refundedBs).toFixed(2)),
        validatedBs: heldBs,
        appliedBs: 0,
        refundedBs,
        refundableBs,
        unvalidatedBs: pendingBs,
        paymentMethodLabel: 'Registro histórico',
        refundDefaultMethod: 'efectivo',
        refundDefaultAccount: '',
        isMoneyHeld: refundableBs > 0.009,
        isReadyToReturn,
        isPartiallyRefunded: refundedBs > 0.009 && heldBs > 0.009,
        isFullyResolved: pendingBs <= 0.009 && heldBs <= 0.009 && refundableBs <= 0.009,
        returnedAt: row.finalizedAt || row.updatedAt,
        refundPaymentMethodLabel: 'Ver recibo en Caja Grande',
        receiptCodes: '',
        registeredBy: row.finalizedByName || row.responsibleName || '-',
        statusLabel: pendingBs > 0.009 ? 'Garantía por cobrar' : isReadyToReturn ? 'Lista para devolver' : heldBs > 0.009 ? 'En custodia' : 'Liquidada',
      };
    })
    .filter(Boolean);
  }, [legacyReceivableRows, needsGuaranteeDetail]);

  const guaranteeLifecycleRows = useMemo(
    () => [...regularGuaranteeLifecycleRows, ...legacyGuaranteeLifecycleRows],
    [legacyGuaranteeLifecycleRows, regularGuaranteeLifecycleRows],
  );

  const guaranteesToReturnRows = useMemo(() => guaranteeLifecycleRows
    .filter((row) => row.unvalidatedBs > 0.009 || row.refundableBs > 0.009)
    .sort((a, b) => Number(b.isReadyToReturn) - Number(a.isReadyToReturn) || new Date(b.eventDate ?? 0) - new Date(a.eventDate ?? 0)),
  [guaranteeLifecycleRows]);

  const returnedGuaranteeRows = useMemo(() => guaranteeLifecycleRows
    .filter((row) => row.isFullyResolved && (row.refundedBs > 0.009 || row.appliedBs > 0.009))
    .map((row) => {
      const hasRefund = row.refundedBs > 0.009;
      return {
        ...row,
        paymentMethodLabel: hasRefund ? row.refundPaymentMethodLabel : row.paymentMethodLabel,
        receiptCodes: hasRefund ? row.receiptCodes : row.paymentReceiptCodes,
        registeredBy: hasRefund ? row.registeredBy : row.paymentRegisteredBy,
        statusLabel: getGuaranteeResolutionLabel(row),
      };
    })
    .sort((left, right) => new Date(right?.returnedAt ?? 0) - new Date(left?.returnedAt ?? 0)),
  [guaranteeLifecycleRows]);

  const lightweightGuaranteeMetrics = useMemo(() => {
    if (needsGuaranteeDetail) return null;
    return rentals.reduce((totals, rental) => {
      if (rental?.deletedAt) return totals;
      const status = String(rental?.status ?? '').toLowerCase();
      if (!['active', 'returned'].includes(status)) return totals;
      const contract = getRentalContract(rental);
      const guaranteeInfo = getRentalGuaranteeInfo(rental, contract);
      if (guaranteeInfo.declaredBs <= 0) return totals;
      const ledgerEvidence = getGuaranteeLedgerEvidence(contract);
      const paidBs = Math.max(
        toNumber(ledgerEvidence?.paidBs),
        guaranteeInfo.isValidated ? guaranteeInfo.validatedBs : 0,
        toNumber(rental?.depositBs),
      );
      const appliedBs = Math.max(
        toNumber(ledgerEvidence?.appliedBs),
        toNumber(rental?.returnSettlement?.discountCoveredByDepositBs),
        toNumber(rental?.returnSettlement?.guaranteeAppliedBs),
        toNumber(rental?.guarantee?.appliedBs),
        toNumber(contract?.guarantee?.appliedBs),
      );
      const refundedBs = Math.max(
        toNumber(ledgerEvidence?.refundedBs),
        toNumber(rental?.guarantee?.refundedBs),
        toNumber(contract?.guarantee?.refundedBs),
      );
      const pendingRefundBs = Math.max(0, paidBs - appliedBs - refundedBs);
      if (pendingRefundBs > 0.009 || guaranteeInfo.unvalidatedBs > 0.009) totals.pendingCount += 1;
      totals.heldBs += pendingRefundBs;
      totals.unvalidatedBs += Math.max(0, guaranteeInfo.unvalidatedBs);
      return totals;
    }, { heldBs: 0, unvalidatedBs: 0, pendingCount: 0 });
  }, [getRentalContract, getRentalGuaranteeInfo, needsGuaranteeDetail, rentals]);

  const calculatedGuaranteesHeldBs = useMemo(
    () => sumBy(guaranteeLifecycleRows.filter((row) => row.isMoneyHeld), (row) => row.refundableBs),
    [guaranteeLifecycleRows],
  );
  const guaranteesHeldBs = needsGuaranteeDetail
    ? calculatedGuaranteesHeldBs
    : Number((lightweightGuaranteeMetrics?.heldBs ?? 0).toFixed(2));
  const unvalidatedGuaranteesBs = useMemo(
    () => needsGuaranteeDetail
      ? sumBy(guaranteeLifecycleRows, (row) => row.unvalidatedBs)
      : Number((lightweightGuaranteeMetrics?.unvalidatedBs ?? 0).toFixed(2)),
    [guaranteeLifecycleRows, lightweightGuaranteeMetrics, needsGuaranteeDetail],
  );
  const operationalBigCashBs = useMemo(
    () => Math.max(0, Number((bigCashBalanceBs - guaranteesHeldBs).toFixed(2))),
    [bigCashBalanceBs, guaranteesHeldBs],
  );
  const dayGuaranteeIncomeBs = useMemo(
    () => sumBy(bigCashGuaranteeRows.filter((movement) => getDateKey(movement.createdAt) === selectedDate), (movement) => movement.amountBs),
    [bigCashGuaranteeRows, selectedDate],
  );

  const loadLegacyAccountingRows = useCallback(async () => {
    try {
      const rows = await api.inventory.getLegacyContracts();
      setLegacyReceivableRows(rows);
      return rows;
    } catch (error) {
      setLegacyReceivableRows([]);
      throw error;
    }
  }, []);

  useEffect(() => {
    if (activeModule !== 'contabilidad_caja_grande') return;
    if (!needsReceivableDetail && !needsGuaranteeDetail && !needsIssueDetail) return;
    let current = true;
    loadLegacyAccountingRows().catch(() => { if (current) setLegacyReceivableRows([]); });
    return () => { current = false; };
  }, [activeModule, cashMovements, loadLegacyAccountingRows, needsGuaranteeDetail, needsIssueDetail, needsReceivableDetail]);

  const pendingReceivableRows = useMemo(
    () => {
      const regularRows = rentals
      .filter((rental) => !receivableExcludedRentalIds.has(String(rental?.id ?? rental?.rentalId ?? '')))
      .map((rental) => {
        const isReturned = String(rental?.status ?? '').toLowerCase() === 'returned';
        const settlement = rental?.returnSettlement ?? {};
        const contract = getRentalContract(rental);
        const contractCode = getCommercialContractCode(contract?.contractCode ?? rental?.contractCode);
        if (!contractCode) return null;
        const breakdown = getRentalReceivableBreakdown(rental, contract);
        const totalBs = breakdown.totalBs;
        const pendingBs = breakdown.totalPendingBs;
        if (pendingBs <= 0) return null;
        return {
          id: rental.id,
          orderCode: rental.orderCode ?? rental.id,
          contractCode,
          customerName: rental.customerName ?? 'Cliente',
          responsibleName: getRentalResponsibleName(rental, contract),
          eventDate: getRentalReceivableEventDate(rental, contract),
          status: isReturned ? 'Liquidacion' : 'Contrato',
          pendingBs,
          contractPendingBs: breakdown.contractPendingBs,
          transportPendingBs: breakdown.transportPendingBs,
          damagePendingBs: breakdown.damagePendingBs,
          totalBs,
          paidBs: breakdown.paidBs,
          guaranteeBs: toNumber(rental?.depositBs),
          penaltiesBs: toNumber(settlement.penaltiesBs ?? rental?.penaltiesBs),
          outstandingRentalBs: toNumber(settlement.outstandingRentalBs),
          refundBs: toNumber(settlement.refundBs ?? rental?.refundBs),
          pendingReturnItems: getPendingReturnItemsForRental(rental),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.pendingBs - a.pendingBs);
      const legacyRows = legacyReceivableRows.filter((row) => Number(row?.totalDueBs ?? 0) > 0.009).map((row) => {
        const contractCode = getCommercialContractCode(row.contractCode);
        if (!contractCode) return null;
        return { id: `legacy-${row.id}`, legacyId: row.id, isLegacy: true, legacySource: row, orderCode: '', contractCode, customerName: row.customerName, responsibleName: row.responsibleName, eventDate: row.contractDate, status: 'Rezagado', pendingBs: Number(row.totalDueBs || 0), contractPendingBs: Number(row.commercialDueBs || 0), transportPendingBs: 0, damagePendingBs: Number(row.damageDueBs || 0), totalBs: Number(row.commercialPendingBs || 0) + Number(row.itemChargesBs || 0), paidBs: Number(row.commercialCollectedBs || 0) + Number(row.damageCollectedBs || 0), guaranteeBs: Number(row.guaranteeHeldBs || 0), penaltiesBs: Number(row.itemChargesBs || 0), outstandingRentalBs: Number(row.commercialDueBs || 0), refundBs: Number(row.refundableGuaranteeBs || 0), pendingReturnItems: getPendingReturnItemsForLegacy(row) };
      }).filter(Boolean);
      return [...regularRows, ...legacyRows].sort((a, b) => b.pendingBs - a.pendingBs);
    },
    [legacyReceivableRows, getRentalContract, getRentalReceivableBreakdown, getRentalResponsibleName, receivableExcludedRentalIds, rentals],
  );

  const pendingReceivableBs = useMemo(
    () => sumBy(pendingReceivableRows, (row) => row.pendingBs),
    [pendingReceivableRows],
  );

  const regularFinalizedReceivableRows = useMemo(
    () => {
      if (!needsFinalizedReceivableDetail) return [];
      return rentals
      .filter((rental) => !receivableExcludedRentalIds.has(String(rental?.id ?? rental?.rentalId ?? '')))
      .map((rental) => {
        const contract = getRentalContract(rental);
        if (!contract?.isFinalized) return null;
        const contractCode = getCommercialContractCode(contract?.contractCode ?? rental?.contractCode);
        if (!contractCode) return null;
        const settlement = rental?.returnSettlement ?? {};
        const breakdown = getRentalReceivableBreakdown(rental, contract);
        const pendingBs = breakdown.totalPendingBs;
        if (pendingBs > 0.009) return null;
        const totalBs = breakdown.totalBs;
        const transportBs = Math.max(
          0,
          toNumber(rental?.deliveryFeeBs),
          toNumber(rental?.totals?.deliveryFeeBs),
          toNumber(contract?.deliveryFeeBs),
          toNumber(contract?.totals?.deliveryFeeBs),
        );
        const penaltiesBs = toNumber(settlement.penaltiesBs ?? rental?.penaltiesBs);
        const contractReferences = {
          contractIds: [contract?.id, rental?.contractId],
          rentalIds: [rental?.id, contract?.rentalId],
          contractCodes: [contract?.contractCode, rental?.contractCode],
          orderCodes: [contract?.orderCode, rental?.orderCode],
          createdAtMs: new Date(
            contract?.approvedAt ?? contract?.contractDate ?? contract?.createdAt ?? rental?.createdAt ?? 0,
          ).getTime(),
        };
        const exactCollectionSource = exactFinalizedCollections[String(rental.id)];
        const collectionSource = Array.isArray(exactCollectionSource)
          ? exactCollectionSource
          : getIndexedMovements([
              contract?.id,
              rental?.contractId,
              rental?.id,
              contract?.rentalId,
              contract?.contractCode,
              rental?.contractCode,
              contract?.orderCode,
              rental?.orderCode,
            ]);
        const collectionMovements = collectionSource
          .filter((movement) => {
            if (toNumber(movement?.amountBs) <= 0 || movement?.isInternalTransfer) return false;
            if (!cashMovementMatchesContractReferences(movement, contractReferences)) return false;

            const breakdown = Array.isArray(movement?.collectionBreakdown) ? movement.collectionBreakdown : [];
            const hasOperationalBreakdown = breakdown.some((entry) => {
              const target = normalizeText(entry?.target);
              return target && !target.includes('guarantee') && !target.includes('garantia') && toNumber(entry?.amountBs) > 0;
            });
            const hasOperationalAllocation = toNumber(movement?.contractAllocationBs) > 0
              || toNumber(movement?.damageCollectedBs) > 0
              || toNumber(movement?.transportRevenueBs) > 0;

            return !isGuaranteeMovement(movement) || hasOperationalBreakdown || hasOperationalAllocation;
          })
          .map((movement) => ({
            id: movement.id,
            concept: getCollectionConceptLabel(movement),
            description: String(movement?.receiptDetail ?? movement?.description ?? '').trim(),
            amountBs: toNumber(movement.amountBs),
            createdAt: movement.receiptIssuedAt ?? movement.createdAt,
            paymentMethodLabel: getPaymentMethodLabel(movement),
            registeredBy: getMovementUserLabel(movement),
            receiptCode: String(movement?.receiptCode ?? movement?.receipt ?? '').trim(),
            accountingTag: normalizeText(movement?.accountingTag),
            category: normalizeText(movement?.category),
            collectionTarget: normalizeText(movement?.collectionTarget),
            isExtra: normalizeText(movement?.accountingTag) === 'contract_extra_collection'
              || normalizeText(movement?.category) === 'cobro_extra_contrato'
              || normalizeText(movement?.collectionTarget) === 'extra',
          }))
          .sort((a, b) => new Date(a.createdAt ?? 0) - new Date(b.createdAt ?? 0));
        return {
          id: rental.id,
          contractId: contract.id ?? rental.contractId ?? '',
          orderCode: rental.orderCode ?? rental.id,
          contractCode,
          contractCreatedAtMs: contractReferences.createdAtMs,
          customerName: rental.customerName ?? contract.customerName ?? 'Cliente',
          responsibleName: getRentalResponsibleName(rental, contract),
          eventDate: getRentalReceivableEventDate(rental, contract),
          finalizedAt: contract.finalizedAt ?? rental.finalizedAt ?? rental.returnedAt ?? rental.updatedAt,
          finalizedByName: contract.finalizedByName ?? '',
          totalBs,
          paidBs: breakdown.paidBs,
          transportBs,
          damageBs: Math.max(0, penaltiesBs),
          extraBs: collectionMovements.reduce((total, movement) => total + (movement.isExtra ? Math.max(0, toNumber(movement.amountBs)) : 0), 0),
          settledBs: Math.max(0, totalBs + penaltiesBs),
          collectionMovements,
          collectionsLoaded: Array.isArray(exactCollectionSource),
        };
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.finalizedAt ?? 0) - new Date(a.finalizedAt ?? 0));
    },
    [exactFinalizedCollections, getIndexedMovements, getMovementUserLabel, getRentalContract, getRentalReceivableBreakdown, getRentalResponsibleName, needsFinalizedReceivableDetail, receivableExcludedRentalIds, rentals],
  );

  const finalizedReceivableRows = useMemo(() => {
    const legacyRows = legacyReceivableRows
      .filter((row) => row?.isResolved && (toNumber(row?.commercialCollectedBs) > 0.009 || toNumber(row?.damageCollectedBs) > 0.009))
      .map((row) => ({
        id: `legacy-finalized-${row.id}`,
        legacyId: row.id,
        isLegacy: true,
        legacySource: row,
        contractId: row.id,
        orderCode: '',
        contractCode: getCommercialContractCode(row.contractCode),
        customerName: row.customerName || 'Cliente',
        responsibleName: row.responsibleName || 'Sin responsable',
        eventDate: row.contractDate,
        finalizedAt: row.finalizedAt || row.updatedAt,
        finalizedByName: row.finalizedByName || row.responsibleName || '-',
        totalBs: toNumber(row.commercialPendingBs) + toNumber(row.itemChargesBs),
        paidBs: toNumber(row.commercialCollectedBs) + toNumber(row.damageCollectedBs),
        transportBs: 0,
        damageBs: toNumber(row.itemChargesBs),
        extraBs: 0,
        settledBs: toNumber(row.commercialCollectedBs) + toNumber(row.damageCollectedBs),
        collectionMovements: [],
        collectionsLoaded: true,
      }))
      .filter((row) => row.contractCode);
    return [...regularFinalizedReceivableRows, ...legacyRows]
      .sort((a, b) => new Date(b.finalizedAt ?? 0) - new Date(a.finalizedAt ?? 0));
  }, [legacyReceivableRows, regularFinalizedReceivableRows]);

  const derivedReturnIssueRows = useMemo(
    () => {
      if (!needsIssueDetail) return [];
      return rentals
      .filter((rental) => !rental?.deletedAt && String(rental?.status ?? '').toLowerCase() === 'returned')
      .flatMap((rental) => {
        const contract = getRentalContract(rental);
        const settlement = rental?.returnSettlement ?? {};
        const damagePendingTotalBs = getRentalReceivableBreakdown(rental, contract).damagePendingBs;
        const issueLines = Array.isArray(rental.returnIssueSummary) && rental.returnIssueSummary.length > 0
          ? rental.returnIssueSummary
          : Array.isArray(rental.returnReport)
            ? rental.returnReport
            : [];
        const relevantLines = consolidateReturnIssueLines(issueLines, rental.id)
          .filter((line) => toNumber(line.damagedQty) > 0 || toNumber(line.missingQty) > 0 || toNumber(line.penaltyBs) > 0);
        const clientPenaltyBs = sumBy(
          relevantLines.filter((line) => !['transporte', 'lavado'].includes(String(line.chargeOwner ?? '').toLowerCase())),
          (line) => line.penaltyBs,
        );
        let remainingSettledBs = Math.max(0, Number((clientPenaltyBs - Math.min(clientPenaltyBs, damagePendingTotalBs)).toFixed(2)));
        return relevantLines
          .map((line, index) => {
            const chargeOwner = ['transporte', 'lavado'].includes(String(line.chargeOwner ?? '').toLowerCase())
              ? String(line.chargeOwner).toLowerCase()
              : 'cliente';
            const penaltyBs = toNumber(line.penaltyBs);
            const settledDamageBs = chargeOwner === 'cliente'
              ? Math.min(penaltyBs, remainingSettledBs)
              : 0;
            if (chargeOwner === 'cliente') remainingSettledBs = Math.max(0, Number((remainingSettledBs - settledDamageBs).toFixed(2)));
            const pendingDamageBs = chargeOwner === 'cliente'
              ? Math.max(0, Number((penaltyBs - settledDamageBs).toFixed(2)))
              : 0;
            return {
              id: `${rental.id}-${line.lineKey ?? line.itemId ?? index}`,
              rentalId: rental.id,
              lineKey: String(line?.lineKey ?? '').trim(),
              itemId: String(line?.itemId ?? '').trim(),
              orderCode: rental.orderCode ?? '',
              contractCode: contract?.contractCode ?? rental?.contractCode ?? rental?.orderCode ?? rental.id,
              customerName: rental.customerName ?? contract?.customerName ?? 'Cliente',
              responsibleName: getRentalResponsibleName(rental, contract),
              eventDate: rental.eventDate ?? contract?.eventDate ?? rental.deliveryDate ?? rental.createdAt,
              returnedAt: rental.returnedAt,
              itemName: line.itemName ?? 'Item',
              damagedQty: toNumber(line.damagedQty),
              missingQty: toNumber(line.missingQty),
              damagedUnitChargeBs: toNumber(line.damagedUnitChargeBs),
              missingUnitChargeBs: toNumber(line.missingUnitChargeBs),
              penaltyBs,
              chargeOwner,
              note: line.damageNote ?? '',
              pendingDamageBs,
              settledDamageBs,
              damagePendingTotalBs,
              pendingCollectionBs: pendingDamageBs,
              pendingBs: pendingDamageBs,
              totalBs: toNumber(rental?.totals?.totalBs),
              paidBs: toNumber(rental?.payment?.paidAtRentalBs ?? rental?.totals?.paidAtRentalBs),
              guaranteeBs: toNumber(rental?.depositBs),
              penaltiesBs: toNumber(settlement.penaltiesBs ?? rental?.penaltiesBs),
              outstandingRentalBs: toNumber(settlement.outstandingRentalBs),
              refundBs: toNumber(settlement.refundBs ?? rental?.refundBs),
              status: 'Liquidacion',
            };
          });
      })
      .sort((a, b) => new Date(b.returnedAt ?? 0) - new Date(a.returnedAt ?? 0));
    },
    [getRentalContract, getRentalReceivableBreakdown, getRentalResponsibleName, needsIssueDetail, rentals],
  );

  const regularReturnIssueRows = useMemo(
    () => {
      if (!needsIssueDetail) return [];
      if (!Array.isArray(cashReturnIssues) || cashReturnIssues.length === 0) return derivedReturnIssueRows;

      const consolidatedCashRows = consolidateReturnIssueLines(cashReturnIssues);
      return consolidatedCashRows.map((row) => {
        const rentalId = String(row?.rentalId ?? '').trim();
        const lineKey = String(row?.lineKey ?? '').trim();
        const itemId = String(row?.itemId ?? '').trim();
        const exactDerivedRow = derivedReturnIssueRows.find((entry) => String(entry.id) === String(row.id));
        const lineDerivedRow = !exactDerivedRow && lineKey
          ? derivedReturnIssueRows.find((entry) =>
              String(entry?.rentalId ?? '') === rentalId
              && String(entry?.lineKey ?? '') === lineKey,
            )
          : null;
        const itemMatches = !exactDerivedRow && !lineDerivedRow && itemId
          ? derivedReturnIssueRows.filter((entry) =>
              String(entry?.rentalId ?? '') === rentalId
              && String(entry?.itemId ?? '') === itemId,
            )
          : [];
        const derivedRow = exactDerivedRow ?? lineDerivedRow ?? (itemMatches.length === 1 ? itemMatches[0] : null);

        // La rental actual manda sobre un resumen ligero desactualizado.
        const merged = { ...row, ...(derivedRow ?? {}) };
        const pendingDamageBs = derivedRow
          ? toNumber(derivedRow.pendingDamageBs)
          : row.pendingDamageBs !== undefined
            ? toNumber(row.pendingDamageBs)
            : toNumber(row.pendingCollectionBs);
        const settledDamageBs = derivedRow
          ? toNumber(derivedRow.settledDamageBs)
          : row.settledDamageBs !== undefined
            ? toNumber(row.settledDamageBs)
            : 0;

        return {
          ...merged,
          pendingDamageBs,
          settledDamageBs,
          pendingBs: pendingDamageBs,
          status: 'Liquidacion',
        };
      }).sort((a, b) => new Date(b?.returnedAt ?? 0) - new Date(a?.returnedAt ?? 0));
    },
    [cashReturnIssues, derivedReturnIssueRows, needsIssueDetail],
  );

  const legacyReturnIssueRows = useMemo(() => {
    if (!needsIssueDetail) return [];
    return legacyReceivableRows.flatMap((row) => {
    const chargeLines = (Array.isArray(row?.items) ? row.items : [])
      .filter((line) => ['missing', 'damaged', 'resolved'].includes(String(line?.status ?? '').toLowerCase()) && toNumber(line?.chargeBs) > 0.009);
    let remainingPendingBs = Math.max(0, toNumber(row?.damageDueBs));
    return chargeLines.map((line, index) => {
      const penaltyBs = Math.max(0, toNumber(line.chargeBs));
      const pendingDamageBs = Math.min(penaltyBs, remainingPendingBs);
      remainingPendingBs = Math.max(0, Number((remainingPendingBs - pendingDamageBs).toFixed(2)));
      return {
        id: `legacy-issue-${row.id}-${line.id || index}`,
        isLegacy: true,
        legacyId: row.id,
        legacySource: row,
        rentalId: '',
        contractId: row.id,
        lineKey: line.id || `legacy-line-${index}`,
        itemId: line.itemId || '',
        orderCode: '',
        contractCode: getCommercialContractCode(row.contractCode),
        customerName: row.customerName || 'Cliente',
        responsibleName: row.responsibleName || 'Sin responsable',
        eventDate: row.contractDate,
        returnedAt: line.resolvedAt || row.updatedAt || row.contractDate,
        itemName: line.itemName || 'Ítem',
        damagedQty: line.status === 'damaged' ? toNumber(line.quantity) : 0,
        missingQty: line.status === 'damaged' ? 0 : toNumber(line.quantity),
        damagedUnitChargeBs: 0,
        missingUnitChargeBs: 0,
        penaltyBs,
        chargeOwner: 'cliente',
        note: line.note || '',
        pendingDamageBs,
        settledDamageBs: Math.max(0, Number((penaltyBs - pendingDamageBs).toFixed(2))),
        pendingCollectionBs: pendingDamageBs,
        pendingBs: pendingDamageBs,
        totalBs: toNumber(row.commercialPendingBs) + toNumber(row.itemChargesBs),
        paidBs: toNumber(row.commercialCollectedBs) + toNumber(row.damageCollectedBs),
        guaranteeBs: toNumber(row.guaranteeHeldBs),
        penaltiesBs: toNumber(row.itemChargesBs),
        outstandingRentalBs: toNumber(row.commercialDueBs),
        refundBs: toNumber(row.refundableGuaranteeBs),
        status: 'Rezagado',
      };
    }).filter((line) => line.contractCode);
  });
  }, [legacyReceivableRows, needsIssueDetail]);

  const returnIssueRows = useMemo(
    () => [...regularReturnIssueRows, ...legacyReturnIssueRows]
      .sort((a, b) => new Date(b?.returnedAt ?? 0) - new Date(a?.returnedAt ?? 0)),
    [legacyReturnIssueRows, regularReturnIssueRows],
  );

  const normalizedBigCashWorkspaceQuery = useMemo(
    () => normalizeText(bigCashWorkspaceQuery),
    [bigCashWorkspaceQuery],
  );
  const filterBigCashWorkspaceRows = (rows, rangeKey, getRowDate) => {
    const range = bigCashWorkspaceRanges[rangeKey] ?? {};
    return rows.filter((row) => {
      const dateKey = getDateKey(getRowDate(row));
      if (range.dateFrom && (!dateKey || dateKey < range.dateFrom)) return false;
      if (range.dateTo && (!dateKey || dateKey > range.dateTo)) return false;
      return !normalizedBigCashWorkspaceQuery
        || normalizeText(JSON.stringify(row)).includes(normalizedBigCashWorkspaceQuery);
    });
  };
  const visibleReceivableRows = filterBigCashWorkspaceRows(pendingReceivableRows, 'receivables', (row) => row.eventDate);
  const visibleFinalizedReceivableRows = filterBigCashWorkspaceRows(
    finalizedReceivableRows,
    'receivables',
    (row) => row.eventDate,
  );
  const loadExactFinalizedCollections = useCallback(async (rows, { force = false } = {}) => {
    const pendingRows = (Array.isArray(rows) ? rows : [])
      .filter((row) => force || !Object.prototype.hasOwnProperty.call(exactFinalizedCollections, String(row?.id ?? '')));
    if (!pendingRows.length) return true;

    const pendingIds = pendingRows.map((row) => String(row.id));
    setLoadingFinalizedCollectionIds((current) => [...new Set([...current, ...pendingIds])]);
    setFinalizedCollectionsError('');
    try {
      const references = pendingRows.map(getReceivableCollectionReferences);
      const result = await api.cash.getContractCollections(references);
      const groupsByKey = new Map((Array.isArray(result?.groups) ? result.groups : [])
        .map((group) => [String(group?.key ?? ''), group]));
      const loadedCollections = {};
      pendingRows.forEach((row) => {
        const key = String(row.id);
        const reference = getReceivableCollectionReferences(row);
        const group = groupsByKey.get(key);
        if (!Array.isArray(group?.movements)) {
          throw new Error('El servidor no devolvio el historial de este contrato. Vuelve a abrir Ver cobros para reintentar.');
        }
        loadedCollections[key] = group.movements
          .filter((movement) => cashMovementMatchesContractReferences(movement, reference));
      });
      setExactFinalizedCollections((current) => ({ ...current, ...loadedCollections }));
      return true;
    } catch (error) {
      setFinalizedCollectionsError(error?.message || 'No se pudo cargar el historial completo de cobros.');
      return false;
    } finally {
      setLoadingFinalizedCollectionIds((current) => current.filter((id) => !pendingIds.includes(id)));
    }
  }, [exactFinalizedCollections]);
  const toggleFinalizedCollections = useCallback((row) => {
    if (expandedFinalizedReceivableId === row.id) {
      setExpandedFinalizedReceivableId('');
      return;
    }
    setExpandedFinalizedReceivableId(row.id);
    void loadExactFinalizedCollections([row], { force: true });
  }, [expandedFinalizedReceivableId, loadExactFinalizedCollections]);
  const openFinalizedReceivablesReport = useCallback(async () => {
    if (!visibleFinalizedReceivableRows.length) return;
    const loaded = await loadExactFinalizedCollections(visibleFinalizedReceivableRows, { force: true });
    if (loaded) setShowFinalizedReceivablesReport(true);
  }, [loadExactFinalizedCollections, visibleFinalizedReceivableRows]);
  const visibleGuaranteeRows = filterBigCashWorkspaceRows(guaranteesToReturnRows, 'guarantees', (row) => row.eventDate);
  const visibleReturnedGuaranteeRows = filterBigCashWorkspaceRows(
    returnedGuaranteeRows,
    'guarantees',
    (row) => row.eventDate,
  );
  const filteredReturnIssueRows = (() => {
    const range = bigCashWorkspaceRanges.issues ?? {};
    return returnIssueRows.filter((row) => {
      const dateKey = getDateKey(row.returnedAt ?? row.createdAt);
      if (range.dateFrom && (!dateKey || dateKey < range.dateFrom)) return false;
      if (range.dateTo && (!dateKey || dateKey > range.dateTo)) return false;
      if (!normalizedBigCashWorkspaceQuery) return true;
      const issueSearchText = normalizeText([
        row.contractCode,
        row.orderCode,
        row.customerName,
        row.responsibleName,
        row.itemName,
        row.note,
        row.damagedQty > 0 ? `${row.damagedQty} danado roto` : '',
        row.missingQty > 0 ? `${row.missingQty} faltante` : '',
      ].filter(Boolean).join(' '));
      return issueSearchText.includes(normalizedBigCashWorkspaceQuery);
    });
  })();
  const visiblePendingReturnIssueRows = filteredReturnIssueRows.filter(
    (row) => row.chargeOwner === 'cliente' && toNumber(row.pendingDamageBs) > 0.009,
  );
  const visibleSettledReturnIssueRows = filteredReturnIssueRows.filter(
    (row) => row.chargeOwner !== 'cliente' || toNumber(row.pendingDamageBs) <= 0.009,
  );
  const visibleReturnIssueRows = returnIssuesView === 'pending'
    ? visiblePendingReturnIssueRows
    : visibleSettledReturnIssueRows;
  const pendingReturnIssueContractRows = useMemo(
    () => groupReturnIssuesByContract(
      returnIssueRows.filter((row) => row.chargeOwner === 'cliente' && toNumber(row.pendingDamageBs) > 0.009),
    ),
    [returnIssueRows],
  );
  const settledReturnIssueContractRows = useMemo(
    () => groupReturnIssuesByContract(
      returnIssueRows.filter((row) => row.chargeOwner !== 'cliente' || toNumber(row.pendingDamageBs) <= 0.009),
    ),
    [returnIssueRows],
  );
  const visibleReturnIssueContractRows = useMemo(
    () => groupReturnIssuesByContract(visibleReturnIssueRows),
    [visibleReturnIssueRows],
  );
  const visiblePrepaidRows = filterBigCashWorkspaceRows(prepaidLedgerRows, 'prepaid', (row) => row.createdAt);
  const visibleReceivableTotalBs = sumBy(visibleReceivableRows, (row) => row.pendingBs);
  const visibleFinalizedReceivableTotalBs = sumBy(visibleFinalizedReceivableRows, (row) => row.settledBs);
  const selectedVipReportClient = useMemo(
    () => prepaidClientRows.find((row) => String(row.id) === String(vipReportClientId)) ?? prepaidClientRows[0] ?? null,
    [prepaidClientRows, vipReportClientId],
  );
  const vipReportRows = useMemo(() => {
    if (!selectedVipReportClient) return [];
    const range = bigCashWorkspaceRanges.prepaid ?? { dateFrom: '', dateTo: '' };
    return prepaidLedgerRows
      .filter((row) => String(row.client?.id ?? '') === String(selectedVipReportClient.id))
      .filter((row) => {
        const key = getDateKey(row.createdAt);
        if (range.dateFrom && key < range.dateFrom) return false;
        if (range.dateTo && key > range.dateTo) return false;
        return true;
      })
      .slice()
      .sort((a, b) => new Date(a.createdAt ?? 0) - new Date(b.createdAt ?? 0));
  }, [bigCashWorkspaceRanges.prepaid, prepaidLedgerRows, selectedVipReportClient]);
  const vipReportSummary = useMemo(() => {
    const depositsBs = sumBy(vipReportRows.filter((row) => row.amountBs > 0), (row) => row.amountBs);
    const usedBs = sumBy(vipReportRows.filter((row) => row.amountBs < 0), (row) => Math.abs(row.amountBs));
    const first = vipReportRows[0];
    const openingBs = first ? Number((toNumber(first.balanceAfterBs) - toNumber(first.amountBs)).toFixed(2)) : toNumber(selectedVipReportClient?.balanceBs);
    const closingBs = vipReportRows.length ? toNumber(vipReportRows[vipReportRows.length - 1].balanceAfterBs) : toNumber(selectedVipReportClient?.balanceBs);
    return { depositsBs, usedBs, openingBs, closingBs };
  }, [selectedVipReportClient, vipReportRows]);

  const openVipTopUp = () => {
    const firstClientId = vipReportClientId || prepaidClientRows[0]?.id || '';
    setVipTopUpForm({ clientId: firstClientId, date: getInputDate(), amountBs: '', paymentMethod: 'efectivo', paymentAccount: '', reason: '', notes: '' });
    setVipTopUpError('');
    setVipTopUpModalOpen(true);
  };

  const submitVipTopUp = async (event) => {
    event.preventDefault();
    if (vipTopUpSubmitting) return;
    setVipTopUpError('');
    const amountBs = Math.max(0, toNumber(vipTopUpForm.amountBs));
    if (!vipTopUpForm.clientId || amountBs <= 0 || !String(vipTopUpForm.reason ?? '').trim()) {
      setVipTopUpError('Completa cliente, monto y motivo de la recarga.');
      return;
    }
    if (vipTopUpForm.paymentMethod === 'qr' && !vipTopUpForm.paymentAccount) {
      setVipTopUpError('Selecciona la cuenta QR que recibio el dinero.');
      return;
    }
    setVipTopUpSubmitting(true);
    try {
      const result = await api.cash.topUpVipPrepaid({
        ...vipTopUpForm,
        amountBs,
        createdBy: currentUserName,
        responsible: currentUserName,
      });
      if (result?.movement) await printCashReceipt(result.movement);
      setVipTopUpModalOpen(false);
      setVipReportClientId(vipTopUpForm.clientId);
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('copetin:vip-prepaid-updated', { detail: result }));
    } catch (error) {
      setVipTopUpError(error?.message || 'No se pudo registrar la recarga VIP.');
    } finally {
      setVipTopUpSubmitting(false);
    }
  };

  const exportVipReportWorkbook = async () => {
    if (isExportingVipReport || !selectedVipReportClient) return;
    setIsExportingVipReport(true);
    try {
      const excelModule = await import('exceljs');
      const ExcelJS = excelModule.default ?? excelModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'El Copetín';
      workbook.company = 'Copetín SRL';
      const sheet = workbook.addWorksheet('Estado de cuenta VIP', { views: [{ state: 'frozen', ySplit: 8 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
      sheet.columns = [{ width: 7 }, { width: 19 }, { width: 30 }, { width: 18 }, { width: 16 }, { width: 18 }, { width: 18 }, { width: 18 }];
      sheet.mergeCells('A1:H1'); sheet.getCell('A1').value = 'EL COPETÍN · ESTADO DE CUENTA PREPAGO VIP';
      sheet.getCell('A1').font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 }; sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
      sheet.mergeCells('A2:J2'); sheet.getCell('A2').value = selectedVipReportClient.name; sheet.getCell('A2').font = { bold: true, size: 18 };
      const range = bigCashWorkspaceRanges.prepaid ?? {};
      sheet.mergeCells('A3:J3'); sheet.getCell('A3').value = `Periodo: ${range.dateFrom || 'Inicio'} — ${range.dateTo || 'Fin'} · Generado: ${new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}`;
      sheet.getRow(5).values = ['Saldo inicial', vipReportSummary.openingBs, 'Recargas', vipReportSummary.depositsBs, 'Consumos', vipReportSummary.usedBs, 'Saldo final', vipReportSummary.closingBs];
      [2,4,6,8].forEach((c) => { sheet.getRow(5).getCell(c).numFmt = '[$Bs-es-BO] #,##0.00'; });
      sheet.getRow(7).values = ['N°', 'Fecha / hora', 'Movimiento', 'Contrato / OS', 'Evento', 'Recarga', 'Consumo', 'Saldo'];
      sheet.getRow(7).eachCell((cell) => { cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } }; cell.alignment = { wrapText: true, horizontal: 'center' }; });
      vipReportRows.forEach((row, index) => {
        const excelRow = sheet.addRow([index + 1, row.createdAt ? new Date(row.createdAt) : '', row.description || (row.amountBs >= 0 ? 'Recarga VIP' : 'Consumo VIP'), row.reference || '-', row.eventDate ? new Date(row.eventDate) : '', row.amountBs > 0 ? row.amountBs : 0, row.amountBs < 0 ? Math.abs(row.amountBs) : 0, row.balanceAfterBs]);
        excelRow.getCell(2).numFmt = 'dd/mm/yyyy hh:mm'; excelRow.getCell(5).numFmt = 'dd/mm/yyyy'; [6,7,8].forEach((c) => { excelRow.getCell(c).numFmt = '[$Bs-es-BO] #,##0.00'; });
      });
      if (vipReportRows.length) sheet.autoFilter = { from: { row: 7, column: 1 }, to: { row: 7 + vipReportRows.length, column: 8 } };
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `estado-cuenta-vip-${String(selectedVipReportClient.name).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.xlsx`; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
    } catch (error) { console.error(error); window.alert('No se pudo generar el Excel VIP.'); }
    finally { setIsExportingVipReport(false); }
  };

  const printVipReport = () => {
    if (!selectedVipReportClient) return;
    const popup = window.open('', '_blank', 'width=1200,height=850');
    if (!popup) return window.alert('Habilita ventanas emergentes para imprimir el reporte.');
    const esc = (value) => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
    const rows = vipReportRows.map((row) => `<tr><td>${esc(formatDate(row.createdAt))}<br><small>${esc(getHourLabel(row.createdAt))}</small></td><td>${esc(row.description || (row.amountBs >= 0 ? 'Recarga VIP' : 'Consumo VIP'))}</td><td>${esc(row.reference || '-')}</td><td>${row.eventDate ? esc(formatDate(row.eventDate)) : '-'}</td><td class="money">${row.amountBs > 0 ? esc(formatBs(row.amountBs)) : '-'}</td><td class="money">${row.amountBs < 0 ? esc(formatBs(Math.abs(row.amountBs))) : '-'}</td><td class="money">${esc(formatBs(row.balanceAfterBs))}</td></tr>`).join('');
    popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Estado de cuenta VIP</title><style>body{font-family:Arial,sans-serif;color:#172033;padding:28px}h1{margin:0;color:#173a70}p{color:#64748b}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:18px 0}.kpis div{border:1px solid #d7dee8;border-radius:8px;padding:12px}.kpis small{display:block;color:#64748b}.kpis strong{font-size:18px}table{width:100%;border-collapse:collapse;font-size:12px}th{background:#173a70;color:white;padding:9px;text-align:left}td{padding:8px;border-bottom:1px solid #e5e7eb}.money{text-align:right;font-weight:700}@media print{body{padding:0}}</style></head><body><h1>EL COPETÍN · Estado de Cuenta Prepago VIP</h1><h2>${esc(selectedVipReportClient.name)}</h2><p>Rendición de recargas y consumos vinculados a contratos / órdenes.</p><div class="kpis"><div><small>Saldo inicial</small><strong>${esc(formatBs(vipReportSummary.openingBs))}</strong></div><div><small>Recargas</small><strong>${esc(formatBs(vipReportSummary.depositsBs))}</strong></div><div><small>Consumos</small><strong>${esc(formatBs(vipReportSummary.usedBs))}</strong></div><div><small>Saldo final</small><strong>${esc(formatBs(vipReportSummary.closingBs))}</strong></div></div><table><thead><tr><th>Fecha</th><th>Movimiento</th><th>Contrato / OS</th><th>Evento</th><th>Recarga</th><th>Consumo</th><th>Saldo</th></tr></thead><tbody>${rows || '<tr><td colspan="7">Sin movimientos en el rango.</td></tr>'}</tbody></table><script>window.onload=()=>window.print();</script></body></html>`); popup.document.close();
  };

  const finalizedReceivablesReportRange = useMemo(() => {
    const range = bigCashWorkspaceRanges.receivables ?? { dateFrom: '', dateTo: '' };
    const formatRangeDate = (value) => {
      if (!value) return '';
      const [year, month, day] = String(value).split('-');
      return year && month && day ? `${day}/${month}/${year}` : value;
    };
    if (!range.dateFrom && !range.dateTo) return 'Todos los eventos filtrados';
    return `${range.dateFrom ? formatRangeDate(range.dateFrom) : 'Inicio'} — ${range.dateTo ? formatRangeDate(range.dateTo) : 'Fin'}`;
  }, [bigCashWorkspaceRanges]);

  const guaranteesReportRange = useMemo(() => {
    const range = bigCashWorkspaceRanges.guarantees ?? { dateFrom: '', dateTo: '' };
    const formatRangeDate = (value) => {
      if (!value) return '';
      const [year, month, day] = String(value).split('-');
      return year && month && day ? `${day}/${month}/${year}` : value;
    };
    if (!range.dateFrom && !range.dateTo) return 'Todos los eventos filtrados';
    return `${range.dateFrom ? formatRangeDate(range.dateFrom) : 'Inicio'} — ${range.dateTo ? formatRangeDate(range.dateTo) : 'Fin'}`;
  }, [bigCashWorkspaceRanges]);

  const returnIssuesReportRange = useMemo(() => {
    const range = bigCashWorkspaceRanges.issues ?? { dateFrom: '', dateTo: '' };
    const formatRangeDate = (value) => {
      if (!value) return '';
      const [year, month, day] = String(value).split('-');
      return year && month && day ? `${day}/${month}/${year}` : value;
    };
    if (!range.dateFrom && !range.dateTo) return 'Todas las recepciones filtradas';
    return `${range.dateFrom ? formatRangeDate(range.dateFrom) : 'Inicio'} — ${range.dateTo ? formatRangeDate(range.dateTo) : 'Fin'}`;
  }, [bigCashWorkspaceRanges]);

  const exportReturnIssuesWorkbook = async () => {
    if (isExportingReturnIssues || visibleReturnIssueContractRows.length === 0) return;
    setIsExportingReturnIssues(true);
    try {
      const excelModule = await import('exceljs');
      const ExcelJS = excelModule.default ?? excelModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'El Copetín';
      workbook.company = 'Copetín SRL';
      workbook.created = new Date();
      const isPendingView = returnIssuesView === 'pending';

      const sheet = workbook.addWorksheet(isPendingView ? 'Por cobrar' : 'Cobrados y liquidados', {
        views: [{ state: 'frozen', ySplit: 6 }],
        pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      sheet.columns = [
        { width: 7 }, { width: 15 }, { width: 15 }, { width: 28 }, { width: 23 }, { width: 15 },
        { width: 18 }, { width: 10 }, { width: 11 }, { width: 11 }, { width: 16 }, { width: 16 },
        { width: 16 }, { width: 20 },
      ];
      sheet.mergeCells('A1:N1');
      sheet.getCell('A1').value = 'EL COPETÍN · CONTROL DE DAÑOS Y FALTANTES';
      sheet.getCell('A1').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
      sheet.mergeCells('A2:H2');
      sheet.getCell('A2').value = isPendingView ? 'Daños y faltantes por cobrar' : 'Daños y faltantes cobrados y liquidados';
      sheet.getCell('A2').font = { name: 'Calibri', size: 20, bold: true, color: { argb: 'FF172033' } };
      sheet.mergeCells('K2:N2');
      sheet.getCell('K2').value = `Periodo: ${returnIssuesReportRange}`;
      sheet.getCell('K2').alignment = { horizontal: 'right' };
      sheet.mergeCells('A3:H3');
      sheet.getCell('A3').value = `${visibleReturnIssueContractRows.length} contrato(s) · ${visibleReturnIssueRows.length} ítem(s) · Total ${formatBs(visibleReturnIssueTotalBs)}`;
      sheet.mergeCells('K3:N3');
      sheet.getCell('K3').value = `Generado: ${new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}`;
      sheet.getCell('K3').alignment = { horizontal: 'right' };
      sheet.mergeCells('A4:N4');
      sheet.getCell('A4').value = isPendingView
        ? 'Una fila por contrato. Incluye únicamente cargos de daños o faltantes del cliente con saldo pendiente.'
        : 'Una fila por contrato. Incluye cargos cobrados, cubiertos con garantía o liquidados internamente.';
      sheet.getCell('A4').font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };

      const header = sheet.getRow(6);
      header.values = ['N°', 'Contrato', 'OS', 'Cliente', 'Responsable', 'Fecha evento', 'Fecha recepción', 'Ítems', 'Dañados', 'Faltantes', 'Penalización', 'Liquidado', 'Pendiente', 'Estado'];
      header.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });

      visibleReturnIssueContractRows.forEach((group, index) => {
        const eventDateKey = getDateKey(group.eventDate);
        const returnedDate = new Date(group.returnedAt ?? '');
        const validReturnedDate = Number.isNaN(returnedDate.getTime()) ? '' : returnedDate;
        const excelRow = sheet.addRow([
          index + 1,
          group.contractCode || '',
          group.orderCode || '',
          group.customerName || '',
          group.responsibleName || '',
          eventDateKey ? new Date(`${eventDateKey}T12:00:00`) : '',
          validReturnedDate,
          group.itemCount,
          toNumber(group.damagedQty),
          toNumber(group.missingQty),
          toNumber(group.penaltyBs),
          toNumber(group.settledDamageBs),
          toNumber(group.pendingDamageBs),
          group.stateLabel,
        ]);
        excelRow.getCell(6).numFmt = 'dd/mm/yyyy';
        excelRow.getCell(7).numFmt = 'dd/mm/yyyy hh:mm';
        [11, 12, 13].forEach((column) => { excelRow.getCell(column).numFmt = '[$Bs-es-BO] #,##0.00'; });
      });
      const lastRow = Math.max(6, 6 + visibleReturnIssueContractRows.length);
      sheet.autoFilter = { from: { row: 6, column: 1 }, to: { row: lastRow, column: 14 } };
      sheet.pageSetup.printTitlesRow = '1:6';

      const detailSheet = workbook.addWorksheet('Detalle de ítems', {
        views: [{ state: 'frozen', ySplit: 1 }],
        pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      detailSheet.columns = [
        { width: 16 }, { width: 16 }, { width: 28 }, { width: 34 }, { width: 24 }, { width: 20 },
        { width: 16 }, { width: 16 }, { width: 16 }, { width: 22 },
      ];
      const detailHeader = detailSheet.getRow(1);
      detailHeader.values = ['Contrato', 'OS', 'Cliente', 'Ítem', 'Novedad', 'Origen', 'Penalización', 'Liquidado', 'Pendiente', 'Observación'];
      detailHeader.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });
      visibleReturnIssueContractRows.forEach((group) => {
        group.items.forEach((row) => {
          const novelty = [
            row.damagedQty > 0 ? `${row.damagedQty} dañado(s)` : '',
            row.missingQty > 0 ? `${row.missingQty} faltante(s)` : '',
          ].filter(Boolean).join(' / ');
          const detailRow = detailSheet.addRow([
            group.contractCode || '',
            group.orderCode || '',
            group.customerName || '',
            row.itemName || '',
            novelty,
            getReturnIssueOwnerLabel(row.chargeOwner),
            toNumber(row.penaltyBs),
            toNumber(row.settledDamageBs),
            toNumber(row.pendingDamageBs),
            row.note || '',
          ]);
          [7, 8, 9].forEach((column) => { detailRow.getCell(column).numFmt = '[$Bs-es-BO] #,##0.00'; });
        });
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const range = bigCashWorkspaceRanges.issues ?? {};
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `reporte-danos-faltantes-${isPendingView ? 'por-cobrar' : 'liquidados'}-${range.dateFrom || 'inicio'}-${range.dateTo || 'fin'}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('No se pudo exportar el reporte de daños y faltantes.', error);
      window.alert('No se pudo generar el Excel de daños y faltantes. Intenta nuevamente.');
    } finally {
      setIsExportingReturnIssues(false);
    }
  };

  const printReturnIssuesReport = () => {
    const escapeHtml = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
    const popup = window.open('', '_blank', 'width=1400,height=900');
    if (!popup) {
      window.alert('El navegador bloqueó la ventana de impresión. Habilita ventanas emergentes e intenta nuevamente.');
      return;
    }
    const isPendingView = returnIssuesView === 'pending';
    const contractRows = visibleReturnIssueContractRows.map((group, index) => (
      `<tr>
        <td>${index + 1}</td>
        <td><strong>${escapeHtml(group.contractCode || group.orderCode)}</strong><br><small>${escapeHtml(group.orderCode || '')}</small></td>
        <td><strong>${escapeHtml(group.customerName)}</strong></td>
        <td>${escapeHtml(group.responsibleName || '-')}</td>
        <td>${escapeHtml(formatDate(group.eventDate))}</td>
        <td>${escapeHtml(formatDate(group.returnedAt))}</td>
        <td class="center"><strong>${group.itemCount}</strong></td>
        <td class="center"><strong>${group.damagedQty}</strong> dañ. · <strong>${group.missingQty}</strong> falt.</td>
        <td class="money">${escapeHtml(formatBs(group.penaltyBs))}</td>
        <td class="money">${escapeHtml(formatBs(group.settledDamageBs))}</td>
        <td class="money">${escapeHtml(formatBs(group.pendingDamageBs))}</td>
        <td>${escapeHtml(group.stateLabel)}</td>
      </tr>`
    )).join('');
    const detailBlocks = visibleReturnIssueContractRows.map((group) => {
      const itemRows = group.items.map((row) => {
        const novelty = [
          row.damagedQty > 0 ? `${row.damagedQty} dañado(s)` : '',
          row.missingQty > 0 ? `${row.missingQty} faltante(s)` : '',
        ].filter(Boolean).join(' / ');
        return `<tr>
          <td><strong>${escapeHtml(row.itemName)}</strong></td>
          <td>${escapeHtml(novelty || '-')}</td>
          <td>${escapeHtml(getReturnIssueOwnerLabel(row.chargeOwner))}</td>
          <td class="money">${escapeHtml(formatBs(row.penaltyBs))}</td>
          <td class="money">${escapeHtml(formatBs(row.settledDamageBs))}</td>
          <td class="money">${escapeHtml(formatBs(row.pendingDamageBs))}</td>
          <td>${escapeHtml(row.note || 'Sin observación')}</td>
        </tr>`;
      }).join('');
      return `<section class="detail-contract">
        <h2>Contrato ${escapeHtml(group.contractCode || group.orderCode)} · ${escapeHtml(group.customerName)} · ${group.itemCount} ítem(s)</h2>
        <table><thead><tr><th>Ítem</th><th>Novedad</th><th>Origen</th><th>Penalización</th><th>Liquidado</th><th>Pendiente</th><th>Observación</th></tr></thead><tbody>${itemRows}</tbody></table>
      </section>`;
    }).join('');

    popup.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte de daños y faltantes</title><style>@page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;margin:0;font-size:9px;-webkit-print-color-adjust:exact;print-color-adjust:exact}header{display:flex;justify-content:space-between;border-bottom:3px solid #173a70;padding-bottom:10px}h1{margin:4px 0;font-size:23px}.brand{color:#173a70;font-weight:800;letter-spacing:.12em}.meta{text-align:right}.summary{display:flex;gap:10px;margin:12px 0}.summary div{border:1px solid #d7dee8;border-top:3px solid #173a70;padding:9px 12px;min-width:180px}.summary small{display:block;color:#64748b}.summary strong{font-size:17px}table{width:100%;border-collapse:collapse;table-layout:fixed}th{background:#173a70;color:#fff;padding:7px;text-transform:uppercase;font-size:7px}td{padding:7px;border:1px solid #dbe2ea;vertical-align:top}tbody tr:nth-child(even){background:#f8fafc}.money{text-align:right;font-weight:800;white-space:nowrap}.center{text-align:center}.detail-contract{margin-top:16px;break-inside:avoid}.detail-contract h2{font-size:12px;color:#173a70;margin:0 0 6px}.no-print{text-align:right;margin-top:12px}.no-print button{border:0;border-radius:8px;background:#e84a00;color:#fff;padding:9px 14px;font-weight:700}@media print{.no-print{display:none}.detail-contract{break-inside:avoid}}</style></head><body><header><div><div class="brand">EL COPETÍN · CAJA GRANDE</div><h1>${isPendingView ? 'Daños y faltantes por cobrar' : 'Daños y faltantes cobrados y liquidados'}</h1><p>Resumen por contrato con detalle de los ítems afectados.</p></div><div class="meta"><strong>${escapeHtml(returnIssuesReportRange)}</strong><br>${visibleReturnIssueContractRows.length} contrato(s) · ${visibleReturnIssueRows.length} ítem(s)</div></header><section class="summary"><div><small>Contratos</small><strong>${visibleReturnIssueContractRows.length}</strong></div><div><small>Ítems afectados</small><strong>${visibleReturnIssueRows.length}</strong></div><div><small>${isPendingView ? 'Total pendiente' : 'Total liquidado'}</small><strong>${escapeHtml(formatBs(visibleReturnIssueTotalBs))}</strong></div></section><table><thead><tr><th>N°</th><th>Contrato / OS</th><th>Cliente</th><th>Responsable</th><th>Evento</th><th>Recepción</th><th>Ítems</th><th>Novedades</th><th>Penalización</th><th>Liquidado</th><th>Pendiente</th><th>Estado</th></tr></thead><tbody>${contractRows || '<tr><td colspan="12">Sin resultados.</td></tr>'}</tbody></table>${detailBlocks}<div class="no-print"><button onclick="window.print()">Imprimir / guardar PDF</button></div></body></html>`);
    popup.document.close();
    popup.focus();
  };

  const exportPendingReceivablesWorkbook = async () => {
    try {
      const excelModule = await import('exceljs');
      const ExcelJS = excelModule.default ?? excelModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'El Copetín';
      workbook.company = 'Copetín SRL';
      workbook.created = new Date();
      const sheet = workbook.addWorksheet('Por cobrar', {
        views: [{ state: 'frozen', ySplit: 6 }],
        pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      sheet.columns = [
        { width: 7 }, { width: 16 }, { width: 16 }, { width: 30 }, { width: 25 }, { width: 15 },
        { width: 17 }, { width: 17 }, { width: 17 }, { width: 17 }, { width: 17 }, { width: 34 }, { width: 18 }, { width: 16 },
      ];
      sheet.mergeCells('A1:N1');
      sheet.getCell('A1').value = 'EL COPETÍN · CONTROL UNIFICADO DE CUENTAS POR COBRAR';
      sheet.getCell('A1').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
      sheet.mergeCells('A2:I2');
      sheet.getCell('A2').value = 'Pendientes por fecha de evento';
      sheet.getCell('A2').font = { name: 'Calibri', size: 20, bold: true, color: { argb: 'FF172033' } };
      sheet.mergeCells('J2:N2');
      sheet.getCell('J2').value = `Periodo: ${finalizedReceivablesReportRange}`;
      sheet.getCell('J2').alignment = { horizontal: 'right' };
      sheet.mergeCells('A3:I3');
      sheet.getCell('A3').value = `${visibleReceivableRows.length} contrato(s) con deuda real · Total ${formatBs(visibleReceivableTotalBs)}`;
      sheet.mergeCells('J3:N3');
      sheet.getCell('J3').value = `Generado: ${new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}`;
      sheet.getCell('J3').alignment = { horizontal: 'right' };
      sheet.mergeCells('A4:N4');
      sheet.getCell('A4').value = 'El estado operativo “Finalizado” es independiente. Este reporte incluye únicamente contratos cuyo total por cobrar es mayor a cero.';
      sheet.getCell('A4').font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
      const header = sheet.getRow(6);
      header.values = ['N°', 'Contrato', 'OS', 'Cliente', 'Responsable', 'Fecha evento', 'Total contrato', 'Pagado', 'Saldo contrato', 'Transporte', 'Daños / faltantes', 'Ítems por devolver', 'Total por cobrar', 'Estado financiero'];
      header.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });
      visibleReceivableRows.forEach((row, index) => {
        const dateKey = getDateKey(row.eventDate);
        const excelRow = sheet.addRow([
          index + 1, row.contractCode || row.orderCode || '', row.orderCode || '', row.customerName || '',
          row.responsibleName || '', dateKey ? new Date(`${dateKey}T12:00:00`) : '',
          toNumber(row.totalBs), toNumber(row.paidBs), toNumber(row.contractPendingBs),
          toNumber(row.transportPendingBs), toNumber(row.damagePendingBs),
          formatPendingReturnItems(row.pendingReturnItems), toNumber(row.pendingBs), 'Por cobrar',
        ]);
        excelRow.getCell(6).numFmt = 'dd/mm/yyyy';
        [7, 8, 9, 10, 11, 13].forEach((column) => { excelRow.getCell(column).numFmt = '[$Bs-es-BO] #,##0.00'; });
      });
      const lastRow = Math.max(6, 6 + visibleReceivableRows.length);
      sheet.autoFilter = { from: { row: 6, column: 1 }, to: { row: lastRow, column: 14 } };
      sheet.pageSetup.printTitlesRow = '1:6';
      const buffer = await workbook.xlsx.writeBuffer();
      const range = bigCashWorkspaceRanges.receivables ?? {};
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `reporte-por-cobrar-${range.dateFrom || 'inicio'}-${range.dateTo || 'fin'}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('No se pudo exportar el reporte unificado por cobrar.', error);
      window.alert('No se pudo generar el Excel. Intenta nuevamente.');
    }
  };

  const exportGuaranteesWorkbook = async () => {
    if (isExportingGuarantees) return;
    setIsExportingGuarantees(true);
    try {
      const excelModule = await import('exceljs');
      const ExcelJS = excelModule.default ?? excelModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'El Copetín';
      workbook.company = 'Copetín SRL';
      workbook.created = new Date();

      const isReturnedView = guaranteesView === 'returned';
      const rows = isReturnedView ? visibleReturnedGuaranteeRows : visibleGuaranteeRows;
      const totalBs = isReturnedView
        ? sumBy(rows, (row) => row.appliedBs + row.refundedBs)
        : sumBy(rows, (row) => row.refundableBs);
      const sheet = workbook.addWorksheet(isReturnedView ? 'Garantías devueltas' : 'Por devolver', {
        views: [{ state: 'frozen', ySplit: 6 }],
        pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      sheet.columns = [
        { width: 7 }, { width: 15 }, { width: 15 }, { width: 30 }, { width: 24 }, { width: 15 },
        { width: 20 }, { width: 18 }, { width: 18 }, { width: 20 }, { width: 18 }, { width: 18 },
        { width: 20 }, { width: 18 },
      ];
      sheet.mergeCells('A1:N1');
      sheet.getCell('A1').value = 'EL COPETÍN · CONTROL UNIFICADO DE GARANTÍAS';
      sheet.getCell('A1').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
      sheet.mergeCells('A2:J2');
      sheet.getCell('A2').value = isReturnedView ? 'Garantías devueltas y finalizadas' : 'Garantías pendientes y por devolver';
      sheet.getCell('A2').font = { name: 'Calibri', size: 20, bold: true, color: { argb: 'FF172033' } };
      sheet.mergeCells('K2:N2');
      sheet.getCell('K2').value = `Periodo: ${guaranteesReportRange}`;
      sheet.getCell('K2').alignment = { horizontal: 'right' };
      sheet.mergeCells('A3:J3');
      sheet.getCell('A3').value = `${rows.length} garantía(s) · ${isReturnedView ? 'Total resuelto' : 'Saldo por devolver'} ${formatBs(totalBs)}`;
      sheet.mergeCells('K3:N3');
      sheet.getCell('K3').value = `Generado: ${new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}`;
      sheet.getCell('K3').alignment = { horizontal: 'right' };
      sheet.mergeCells('A4:N4');
      sheet.getCell('A4').value = isReturnedView
        ? 'Historial de garantías resueltas mediante devolución o aplicación a daños, respaldadas por sus movimientos de Caja Grande.'
        : 'Detalle separado de garantía acordada, pagada, aplicada, ya devuelta, saldo por devolver y monto aún no pagado.';
      sheet.getCell('A4').font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };

      const header = sheet.getRow(6);
      header.values = isReturnedView
        ? ['N°', 'Contrato', 'OS', 'Cliente', 'Responsable', 'Fecha evento', 'Fecha resolución', 'Resultado', 'Garantía pagada', 'Aplicado', 'Devuelto', 'Método / recibo', 'Registrado por']
        : ['N°', 'Contrato', 'OS', 'Cliente', 'Responsable', 'Fecha evento', 'Situación', 'Acordada', 'Pagada', 'Método', 'Aplicado', 'Ya devuelto', 'Saldo por devolver', 'Falta pagar'];
      header.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });

      rows.forEach((row, index) => {
        const eventDateKey = getDateKey(row.eventDate);
        const returnedDate = new Date(row.returnedAt ?? '');
        const validReturnedDate = Number.isNaN(returnedDate.getTime()) ? '' : returnedDate;
        const values = isReturnedView
          ? [
              index + 1, row.contractCode || '', row.orderCode || '', row.customerName || '', row.responsibleName || '',
              eventDateKey ? new Date(`${eventDateKey}T12:00:00`) : '',
              validReturnedDate, row.statusLabel || '',
              toNumber(row.guaranteePaidBs), toNumber(row.appliedBs), toNumber(row.refundedBs),
              [row.paymentMethodLabel, row.receiptCodes].filter(Boolean).join(' · '), row.registeredBy || '',
            ]
          : [
              index + 1, row.contractCode || '', row.orderCode || '', row.customerName || '', row.responsibleName || '',
              eventDateKey ? new Date(`${eventDateKey}T12:00:00`) : '', row.statusLabel || '',
              toNumber(row.declaredBs), toNumber(row.guaranteePaidBs), row.paymentMethodLabel || '',
              toNumber(row.appliedBs), toNumber(row.refundedBs), toNumber(row.refundableBs), toNumber(row.unvalidatedBs),
            ];
        const excelRow = sheet.addRow(values);
        excelRow.getCell(6).numFmt = 'dd/mm/yyyy';
        if (isReturnedView) excelRow.getCell(7).numFmt = 'dd/mm/yyyy hh:mm';
        (isReturnedView ? [9, 10, 11] : [8, 9, 11, 12, 13, 14]).forEach((column) => {
          excelRow.getCell(column).numFmt = '[$Bs-es-BO] #,##0.00';
        });
      });
      const lastRow = Math.max(6, 6 + rows.length);
      sheet.autoFilter = { from: { row: 6, column: 1 }, to: { row: lastRow, column: isReturnedView ? 13 : 14 } };
      sheet.pageSetup.printTitlesRow = '1:6';

      const buffer = await workbook.xlsx.writeBuffer();
      const range = bigCashWorkspaceRanges.guarantees ?? {};
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `reporte-garantias-${isReturnedView ? 'devueltas' : 'por-devolver'}-${range.dateFrom || 'inicio'}-${range.dateTo || 'fin'}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('No se pudo exportar el reporte de garantías.', error);
      window.alert('No se pudo generar el Excel de garantías. Intenta nuevamente.');
    } finally {
      setIsExportingGuarantees(false);
    }
  };

  const finalizedReceivablesCollectionRows = useMemo(
    () => visibleFinalizedReceivableRows.flatMap((row) =>
      row.collectionMovements.map((movement) => ({ ...movement, contractRow: row }))),
    [visibleFinalizedReceivableRows],
  );

  const exportFinalizedReceivablesWorkbook = async () => {
    if (isExportingFinalizedReceivables) return;
    setIsExportingFinalizedReceivables(true);
    try {
      const excelModule = await import('exceljs');
      const ExcelJS = excelModule.default ?? excelModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'El Copetín';
      workbook.company = 'Copetín SRL';
      workbook.created = new Date();
      workbook.modified = new Date();

      const navy = 'FF173A70';
      const ink = 'FF172033';
      const muted = 'FF64748B';
      const border = 'FFD7DEE8';
      const soft = 'FFF8FAFC';
      const green = 'FF16803C';
      const orange = 'FFE84A00';
      const moneyFormat = '[$Bs-es-BO] #,##0.00';
      const generatedAt = new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
      const setBorders = (cell) => {
        cell.border = {
          top: { style: 'thin', color: { argb: border } },
          left: { style: 'thin', color: { argb: border } },
          bottom: { style: 'thin', color: { argb: border } },
          right: { style: 'thin', color: { argb: border } },
        };
      };
      const styleHeader = (row) => {
        row.height = 26;
        row.eachCell((cell) => {
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: navy } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
          setBorders(cell);
        });
      };
      const styleDataRows = (sheet, startRow, endRow, moneyColumns = []) => {
        for (let rowNumber = startRow; rowNumber <= endRow; rowNumber += 1) {
          const row = sheet.getRow(rowNumber);
          row.height = 22;
          row.eachCell((cell) => {
            cell.font = { name: 'Calibri', size: 10, color: { argb: ink } };
            cell.alignment = { vertical: 'middle', wrapText: true };
            if (rowNumber % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: soft } };
            setBorders(cell);
          });
          moneyColumns.forEach((column) => {
            row.getCell(column).numFmt = moneyFormat;
            row.getCell(column).alignment = { vertical: 'middle', horizontal: 'right' };
          });
        }
      };

      const contractsSheet = workbook.addWorksheet('Contratos finalizados', {
        views: [{ state: 'frozen', ySplit: 8 }],
        pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      contractsSheet.columns = [
        { width: 7 }, { width: 15 }, { width: 15 }, { width: 28 }, { width: 23 },
        { width: 15 }, { width: 17 }, { width: 17 }, { width: 17 }, { width: 18 },
        { width: 18 }, { width: 20 }, { width: 24 },
      ];
      contractsSheet.mergeCells('A1:M1');
      contractsSheet.getCell('A1').value = 'EL COPETÍN · CAJA GRANDE';
      contractsSheet.getCell('A1').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      contractsSheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: navy } };
      contractsSheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'left' };
      contractsSheet.getRow(1).height = 24;
      contractsSheet.mergeCells('A2:I2');
      contractsSheet.getCell('A2').value = 'Reporte de Cobros y Contratos Finalizados';
      contractsSheet.getCell('A2').font = { name: 'Calibri', size: 20, bold: true, color: { argb: ink } };
      contractsSheet.mergeCells('J2:M2');
      contractsSheet.getCell('J2').value = `Periodo: ${finalizedReceivablesReportRange}`;
      contractsSheet.getCell('J2').font = { name: 'Calibri', size: 10, bold: true, color: { argb: muted } };
      contractsSheet.getCell('J2').alignment = { horizontal: 'right', vertical: 'middle' };
      contractsSheet.getRow(2).height = 30;
      contractsSheet.mergeCells('A3:I3');
      contractsSheet.getCell('A3').value = 'Historial de contratos sin saldo pendiente y finalizados administrativamente.';
      contractsSheet.getCell('A3').font = { name: 'Calibri', size: 10, italic: true, color: { argb: muted } };
      contractsSheet.mergeCells('J3:M3');
      contractsSheet.getCell('J3').value = `Generado: ${generatedAt}`;
      contractsSheet.getCell('J3').font = { name: 'Calibri', size: 9, color: { argb: muted } };
      contractsSheet.getCell('J3').alignment = { horizontal: 'right' };

      contractsSheet.mergeCells('A5:D5');
      contractsSheet.getCell('A5').value = `CONTRATOS EN RESULTADO\n${visibleFinalizedReceivableRows.length}`;
      contractsSheet.mergeCells('E5:I5');
      contractsSheet.getCell('E5').value = `TOTAL LIQUIDADO\n${visibleFinalizedReceivableTotalBs}`;
      contractsSheet.mergeCells('J5:M5');
      contractsSheet.getCell('J5').value = `MOVIMIENTOS DE COBRO\n${finalizedReceivablesCollectionRows.filter((row) => row.amountBs > 0).length}`;
      ['A5', 'E5', 'J5'].forEach((address, index) => {
        const cell = contractsSheet.getCell(address);
        cell.font = { name: 'Calibri', size: 12, bold: true, color: { argb: index === 1 ? green : navy } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: index === 1 ? 'FFEDF9F0' : 'FFF1F5FA' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });
      contractsSheet.getCell('E5').numFmt = moneyFormat;
      contractsSheet.getRow(5).height = 42;

      const contractHeaderRow = 7;
      contractsSheet.getRow(contractHeaderRow).values = ['N°', 'Contrato', 'OS', 'Cliente', 'Responsable', 'Fecha evento', 'Total contrato', 'Pagado', 'Transporte', 'Cobro extra', 'Daños / faltantes', 'Total liquidado', 'Finalizado', 'Finalizado por'];
      styleHeader(contractsSheet.getRow(contractHeaderRow));
      visibleFinalizedReceivableRows.forEach((row, index) => {
        const excelRow = contractsSheet.addRow([
          index + 1,
          row.contractCode || row.orderCode || '',
          row.orderCode || '',
          row.customerName || '',
          row.responsibleName || '',
          row.eventDate ? new Date(row.eventDate) : '',
          toNumber(row.totalBs),
          toNumber(row.paidBs),
          toNumber(row.transportBs),
          toNumber(row.extraBs),
          toNumber(row.damageBs),
          toNumber(row.settledBs),
          row.finalizedAt ? new Date(row.finalizedAt) : '',
          row.finalizedByName || '',
        ]);
        excelRow.getCell(6).numFmt = 'dd/mm/yyyy';
        excelRow.getCell(12).numFmt = 'dd/mm/yyyy hh:mm';
      });
      const contractEndRow = Math.max(contractHeaderRow, contractHeaderRow + visibleFinalizedReceivableRows.length);
      styleDataRows(contractsSheet, contractHeaderRow + 1, contractEndRow, [7, 8, 9, 10, 11]);
      if (visibleFinalizedReceivableRows.length) {
        contractsSheet.autoFilter = { from: { row: contractHeaderRow, column: 1 }, to: { row: contractEndRow, column: 13 } };
      }
      contractsSheet.pageSetup.printTitlesRow = `1:${contractHeaderRow}`;
      contractsSheet.headerFooter.oddFooter = '&LEl Copetín · Caja Grande&C&P de &N&RDocumento interno';

      const movementsSheet = workbook.addWorksheet('Detalle de cobros', {
        views: [{ state: 'frozen', ySplit: 7 }],
        pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
      });
      movementsSheet.columns = [
        { width: 7 }, { width: 15 }, { width: 15 }, { width: 28 }, { width: 15 },
        { width: 19 }, { width: 24 }, { width: 22 }, { width: 15 }, { width: 16 }, { width: 24 }, { width: 42 },
      ];
      movementsSheet.mergeCells('A1:L1');
      movementsSheet.getCell('A1').value = 'EL COPETÍN · DETALLE DE COBROS REGISTRADOS';
      movementsSheet.getCell('A1').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      movementsSheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: navy } };
      movementsSheet.mergeCells('A2:H2');
      movementsSheet.getCell('A2').value = 'Trazabilidad de cobros de contratos finalizados';
      movementsSheet.getCell('A2').font = { name: 'Calibri', size: 19, bold: true, color: { argb: ink } };
      movementsSheet.mergeCells('I2:L2');
      movementsSheet.getCell('I2').value = `Periodo: ${finalizedReceivablesReportRange}`;
      movementsSheet.getCell('I2').font = { name: 'Calibri', size: 10, bold: true, color: { argb: muted } };
      movementsSheet.getCell('I2').alignment = { horizontal: 'right' };
      movementsSheet.mergeCells('A4:L4');
      movementsSheet.getCell('A4').value = `${finalizedReceivablesCollectionRows.filter((row) => row.amountBs > 0).length} movimientos de cobro vinculados a ${visibleFinalizedReceivableRows.length} contrato(s).`;
      movementsSheet.getCell('A4').font = { name: 'Calibri', size: 10, bold: true, color: { argb: orange } };

      const movementHeaderRow = 6;
      movementsSheet.getRow(movementHeaderRow).values = [
        'N°', 'Contrato', 'OS', 'Cliente', 'Fecha evento', 'Fecha / hora cobro', 'Qué se cobró', 'Cómo se cobró', 'Monto', 'Recibo', 'Registrado por', 'Detalle',
      ];
      styleHeader(movementsSheet.getRow(movementHeaderRow));
      finalizedReceivablesCollectionRows.forEach((movement, index) => {
        const row = movement.contractRow;
        const excelRow = movementsSheet.addRow([
          index + 1,
          row.contractCode || row.orderCode || '',
          row.orderCode || '',
          row.customerName || '',
          row.eventDate ? new Date(row.eventDate) : '',
          movement.createdAt ? new Date(movement.createdAt) : '',
          movement.concept || '',
          movement.paymentMethodLabel || '-',
          toNumber(movement.amountBs),
          movement.receiptCode || '-',
          movement.registeredBy || '-',
          movement.description || '',
        ]);
        excelRow.getCell(5).numFmt = 'dd/mm/yyyy';
        excelRow.getCell(6).numFmt = 'dd/mm/yyyy hh:mm';
      });
      const movementEndRow = Math.max(movementHeaderRow, movementHeaderRow + finalizedReceivablesCollectionRows.length);
      styleDataRows(movementsSheet, movementHeaderRow + 1, movementEndRow, [9]);
      if (finalizedReceivablesCollectionRows.length) {
        movementsSheet.autoFilter = { from: { row: movementHeaderRow, column: 1 }, to: { row: movementEndRow, column: 12 } };
      }
      movementsSheet.pageSetup.printTitlesRow = `1:${movementHeaderRow}`;
      movementsSheet.headerFooter.oddFooter = '&LEl Copetín · Caja Grande&C&P de &N&RDocumento interno';

      const buffer = await workbook.xlsx.writeBuffer();
      const range = bigCashWorkspaceRanges.receivables ?? {};
      const rangeFile = `${range.dateFrom || 'inicio'}-${range.dateTo || 'fin'}`;
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `reporte-cobros-finalizados-${rangeFile}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('No se pudo exportar el reporte de cobros finalizados.', error);
      window.alert('No se pudo generar el Excel. Intenta nuevamente.');
    } finally {
      setIsExportingFinalizedReceivables(false);
    }
  };

  const printFinalizedReceivablesReport = () => {
    const escapeHtml = (value) => String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
    const popup = window.open('', '_blank', 'width=1400,height=900');
    if (!popup) {
      window.alert('El navegador bloqueó la ventana de impresión. Habilita ventanas emergentes e intenta nuevamente.');
      return;
    }
    const contractRows = visibleFinalizedReceivableRows.map((row, index) => `
      <tr>
        <td class="center">${index + 1}</td>
        <td><strong>${escapeHtml(row.contractCode || row.orderCode || '—')}</strong><br><small>${escapeHtml(row.orderCode || '')}</small></td>
        <td>${escapeHtml(row.customerName || '—')}</td>
        <td>${escapeHtml(row.responsibleName || '—')}</td>
        <td class="center">${escapeHtml(formatDate(row.eventDate))}</td>
        <td class="amount">${escapeHtml(formatBs(row.totalBs))}</td>
        <td class="amount">${escapeHtml(formatBs(row.paidBs))}</td>
        <td class="amount">${escapeHtml(formatBs(row.transportBs))}</td>
        <td class="amount">${escapeHtml(formatBs(row.extraBs))}</td>
        <td class="amount">${escapeHtml(formatBs(row.damageBs))}</td>
        <td class="amount">${escapeHtml(formatBs(row.settledBs))}</td>
        <td class="center">${escapeHtml(formatDate(row.finalizedAt))}</td>
        <td>${escapeHtml(row.finalizedByName || '—')}</td>
      </tr>`).join('');
    const collectionRows = finalizedReceivablesCollectionRows.map((movement, index) => {
      const row = movement.contractRow;
      return `<tr>
        <td class="center">${index + 1}</td>
        <td><strong>${escapeHtml(row.contractCode || row.orderCode || '—')}</strong><br><small>${escapeHtml(row.customerName || '')}</small></td>
        <td>${movement.createdAt ? `${escapeHtml(formatDate(movement.createdAt))}<br><small>${escapeHtml(getHourLabel(movement.createdAt))}</small>` : '—'}</td>
        <td><strong>${escapeHtml(movement.concept || '—')}</strong>${movement.description ? `<br><small>${escapeHtml(movement.description)}</small>` : ''}</td>
        <td>${escapeHtml(movement.paymentMethodLabel || '—')}</td>
        <td class="amount">${escapeHtml(formatBs(movement.amountBs))}</td>
        <td>${escapeHtml(movement.receiptCode || '—')}</td>
        <td>${escapeHtml(movement.registeredBy || '—')}</td>
      </tr>`;
    }).join('');
    popup.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Reporte de cobros y contratos finalizados</title><style>
      @page{size:A4 landscape;margin:10mm;}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#172033;margin:0;font-size:9px;-webkit-print-color-adjust:exact;print-color-adjust:exact}.head{display:grid;grid-template-columns:1fr 260px;gap:20px;border-bottom:3px solid #173a70;padding-bottom:10px}.brand{font-size:8px;letter-spacing:.14em;color:#173a70;font-weight:800;text-transform:uppercase}.head h1{font-size:23px;margin:4px 0}.head p{color:#64748b;margin:0}.meta{border-left:1px solid #cbd5e1;padding-left:14px}.meta div{display:flex;justify-content:space-between;gap:10px;margin:3px 0}.meta span{color:#64748b;text-transform:uppercase;font-size:7px;font-weight:700}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0}.card{border:1px solid #d7dee8;border-top:3px solid #173a70;padding:8px 10px}.card span{display:block;color:#64748b;font-size:7px;font-weight:800;text-transform:uppercase}.card strong{display:block;font-size:17px;color:#173a70;margin-top:4px}.card.money{border-top-color:#16803c}.card.money strong{color:#16803c}.section{margin-top:13px}.section h2{font-size:12px;margin:0 0 5px;padding-bottom:4px;border-bottom:1px solid #cbd5e1}table{width:100%;border-collapse:collapse;table-layout:fixed}th{background:#173a70;color:white;text-transform:uppercase;font-size:7px;padding:6px;border-right:1px solid rgba(255,255,255,.2)}td{padding:6px;border:1px solid #dbe2ea;vertical-align:top}tbody tr:nth-child(even){background:#f8fafc}.center{text-align:center}.amount{text-align:right;font-weight:800;white-space:nowrap}small{color:#64748b}.no-print{margin-top:12px;text-align:right}.no-print button{padding:9px 14px;border:0;border-radius:8px;background:#e84a00;color:white;font-weight:700}@media print{.no-print{display:none}}
    </style></head><body>
      <header class="head"><div><div class="brand">EL COPETÍN · CAJA GRANDE</div><h1>Reporte de Cobros y Contratos Finalizados</h1><p>Historial con trazabilidad de cobros registrados.</p></div><div class="meta"><div><span>Periodo</span><strong>${escapeHtml(finalizedReceivablesReportRange)}</strong></div><div><span>Generado</span><strong>${escapeHtml(new Intl.DateTimeFormat('es-BO',{dateStyle:'medium',timeStyle:'short'}).format(new Date()))}</strong></div><div><span>Contratos</span><strong>${visibleFinalizedReceivableRows.length}</strong></div></div></header>
      <section class="cards"><div class="card"><span>Contratos encontrados</span><strong>${visibleFinalizedReceivableRows.length}</strong></div><div class="card money"><span>Total liquidado</span><strong>${escapeHtml(formatBs(visibleFinalizedReceivableTotalBs))}</strong></div><div class="card"><span>Movimientos de cobro</span><strong>${finalizedReceivablesCollectionRows.filter((row)=>row.amountBs>0).length}</strong></div></section>
      <section class="section"><h2>Contratos finalizados</h2><table><thead><tr><th>N°</th><th>Contrato / OS</th><th>Cliente</th><th>Responsable</th><th>Evento</th><th>Total contrato</th><th>Pagado</th><th>Transporte</th><th>Cobro extra</th><th>Daños / faltantes</th><th>Total liquidado</th><th>Fecha finalización</th><th>Finalizado por</th></tr></thead><tbody>${contractRows || '<tr><td colspan="13">Sin resultados.</td></tr>'}</tbody></table></section>
      <section class="section"><h2>Detalle de cobros realizados</h2><table><thead><tr><th>N°</th><th>Contrato / cliente</th><th>Fecha / hora</th><th>Qué se cobró</th><th>Cómo</th><th>Monto</th><th>Recibo</th><th>Registrado por</th></tr></thead><tbody>${collectionRows || '<tr><td colspan="8">Sin movimientos vinculados.</td></tr>'}</tbody></table></section>
      <div class="no-print"><button onclick="window.print()">Imprimir / guardar PDF</button></div>
    </body></html>`);
    popup.document.close();
    popup.focus();
  };
  const visibleGuaranteePendingRefundBs = sumBy(visibleGuaranteeRows, (row) => row.refundableBs);
  const visibleGuaranteeUnpaidBs = sumBy(visibleGuaranteeRows, (row) => row.unvalidatedBs);
  const visibleReturnedGuaranteeTotalBs = sumBy(visibleReturnedGuaranteeRows, (row) => row.appliedBs + row.refundedBs);
  const visibleReturnIssueTotalBs = sumBy(
    visibleReturnIssueRows,
    (row) => returnIssuesView === 'pending'
      ? row.pendingDamageBs
      : row.chargeOwner === 'cliente'
        ? row.settledDamageBs
        : row.penaltyBs,
  );

  const getReturnIssueOwnerLabel = (owner) => {
    if (owner === 'transporte') return 'Transporte';
    if (owner === 'lavado') return 'Lavado';
    return 'Cliente / contrato';
  };

  const quickReportLinks = [
    'Libro de Caja Grande',
    'Libro de Caja Chica',
    'Flujo de Caja',
    'Movimientos por Fecha',
  ];

  const exportCashRows = (title, rows) => {
    const headers = ['Fecha', 'Caja', 'Tipo', 'Concepto', 'Referencia', 'Monto', 'Usuario'];
    const escapeCsv = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const body = rows.map((movement) => [
      formatDateTime(movement.createdAt),
      isBigCash(movement) ? 'Caja Grande' : 'Caja Chica',
      movement.type || '-',
      movement.description || '-',
      getMovementReference(movement),
      toNumber(movement.amountBs).toFixed(2),
      movement.responsible || movement.createdBy || '-',
    ].map(escapeCsv).join(','));
    const csv = [headers.map(escapeCsv).join(','), ...body].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title}-${selectedDate}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleQuickReport = (label) => {
    if (label === 'Libro de Caja Grande') {
      exportCashRows('libro-caja-grande', bigCashMovementRows);
      return;
    }
    if (label === 'Libro de Caja Chica') {
      exportCashRows('libro-caja-chica', sortedMovements.filter((movement) => isPettyCash(movement)));
      return;
    }
    if (label === 'Movimientos por Fecha') {
      exportCashRows(`movimientos-${selectedDate}`, sortedMovements.filter((movement) => getDateKey(movement.createdAt) === selectedDate));
      return;
    }
    exportCashRows('flujo-caja', sortedMovements);
  };

  const getBigCashMovementType = (movement) => {
    const amount = toNumber(movement?.amountBs);
    if (movement?.isInternalTransfer || amount < 0) {
      return {
        label: 'Retiro',
        className: 'out',
        icon: 'down',
        income: '-',
        withdrawal: formatBs(Math.abs(amount)),
      };
    }
    return {
      label: 'Ingreso',
      className: 'in',
      icon: 'up',
      income: formatBs(amount),
      withdrawal: '-',
    };
  };

  const runningBigCashBalance = (index) => {
    const laterMovements = filteredBigCashRows
      .slice(index + 1)
      .filter((movement) => !isVoidedCashMovement(movement));
    const laterDelta = sumBy(laterMovements, (movement) => movement.amountBs);
    return bigCashBalanceBs - laterDelta;
  };

  const resetCashForm = (patch = {}) => {
    receiptUploadRequest.current++; setReceiptUploading(false);
    const localNow = new Date();
    localNow.setMinutes(localNow.getMinutes() - localNow.getTimezoneOffset());
    setCashForm({
      createdAt: localNow.toISOString().slice(0, 16),
      amountBs: '',
      description: '',
      category: 'varios',
      receiptAttachment: null,
      paymentMethod: 'efectivo',
      paymentAccount: '',
      responsible: currentUserName,
      receipt: '',
      notes: '',
      linkedRentalId: '',
      debtId: '',
      supplierLoanId: '',
      debtKind: 'payable',
      debtDate: '',
      dueDate: '',
      employeeId: '',
      documentId: '',
      requestDate: selectedDate,
      ...patch,
      ...(isPettyView ? { paymentMethod: pettyMethod, paymentAccount: isDigitalPetty ? patch.paymentAccount || '' : '' } : {}),
    });
    setCashActionError('');
    setCashActionFeedback('');
  };

  const loadAdvancePersonnelOptions = useCallback(async (query = '') => {
    setAdvancePersonnelLoading(true);
    setAdvancePersonnelError('');
    try {
      const result = await api.personnel.getOptions({ query, limit: 20 });
      setAdvancePersonnelOptions(Array.isArray(result?.employees) ? result.employees : []);
    } catch (error) {
      setAdvancePersonnelError(error.message || 'No se pudo cargar el personal.');
    } finally {
      setAdvancePersonnelLoading(false);
    }
  }, []);

  const openCashAction = (type, patch = {}) => {
    resetCashForm(patch);
    if (type === 'advance') {
      setAdvancePeopleQuery('');
      void loadAdvancePersonnelOptions('');
    }
    setCashModal(type);
  };

  const handleAdvanceEmployeeChange = (employeeId) => {
    const employee = personnelEmployees.find((entry) => String(entry.id) === String(employeeId)) ?? null;
    setCashForm((current) => ({
      ...current,
      employeeId,
      responsible: employee?.fullName ?? '',
      documentId: employee?.documentId ?? '',
      description: employee ? `Adelanto de sueldo - ${employee.fullName}` : 'Adelanto de sueldo',
    }));
    if (employee) {
      setAdvancePeopleQuery(employee.fullName ?? '');
    }
  };


  const openPettyHistory = (movement = 'all') => {
    setPettyHistoryFilters((current) => ({
      ...current,
      movement,
      dateFrom: '',
      dateTo: '',
      query: '',
    }));
    setIsPettyHistoryOpen(true);
  };

  const applyPettyHistoryPeriod = (period) => {
    const range = getPeriodRange(selectedDate, period);
    setPettyHistoryFilters((current) => ({ ...current, ...range }));
  };

  const openEditPettyExpense = (movement) => {
    if (!movement || isVoidedCashMovement(movement) || isDeletedCashMovement(movement)) return;
    const localDate = new Date(movement.receiptIssuedAt || movement.createdAt);
    localDate.setMinutes(localDate.getMinutes() - localDate.getTimezoneOffset());
    receiptUploadRequest.current++; setReceiptUploading(false);
    setEditingPettyExpense(movement);
    setCashForm({
      createdAt: localDate.toISOString().slice(0, 16),
      amountBs: String(Math.abs(toNumber(movement.amountBs)) || ''),
      description: movement.description || '',
      category: resolvePettyExpenseCategory(movement, customPettyCategories).id,
      receiptAttachment: movement.receiptAttachment ?? null,
      paymentMethod: movement.paymentMethod || 'efectivo',
      paymentAccount: movement.paymentAccount || '',
      responsible: getCashMovementBeneficiary(movement),
      receipt: movement.receipt || '',
      notes: movement.notes || '',
      linkedRentalId: movement.linkedRentalId || '',
      debtId: '', supplierLoanId: '', debtKind: 'payable', debtDate: '', dueDate: '',
      employeeId: '', documentId: '', requestDate: '',
    });
    setCashModal('expense');
    setCashActionError('');
    setCashActionFeedback('');
  };

  const handleDeletePettyExpenseAction = async (movement) => {
    if (!canManageCash || !movement || isVoidedCashMovement(movement)) return;
    const reason = window.prompt('Motivo obligatorio para eliminar este movimiento de Caja Chica:');
    if (!String(reason ?? '').trim()) return;
    if (!window.confirm(`Eliminar logicamente el movimiento "${movement.description}" por ${formatBs(Math.abs(toNumber(movement.amountBs)))}?`)) return;
    setCashActionError('');
    try {
      await onDeletePettyExpense?.({ movementId: movement.id, reason: String(reason).trim() });
      setCashActionFeedback('Gasto eliminado correctamente. Se conservo la auditoria.');
      void loadPettySector('expenses', { filters: { ...pettyWorkspaceRanges.expenses, category: pettyCashTypeFilter, query: pettyCashQuery } });
    } catch (error) {
      setCashActionError(error.message || 'No se pudo eliminar el gasto.');
    }
  };

  const closeCashAction = () => {
    receiptUploadRequest.current++; setReceiptUploading(false);
    setCashModal(null);
    setEditingPettyExpense(null);
    setAdvancePeopleQuery('');
    setCashActionError('');
  };

  const openLegacyEconomicEdit = (row) => {
    const source = row?.legacySource ?? row;
    if (!source?.id) return;
    setLegacyEconomicEditModal(source);
    setLegacyEconomicEditForm({
      commercialPendingBs: String(source.commercialPendingBs ?? ''),
      guaranteePendingBs: String(source.guaranteePendingBs ?? ''),
      guaranteeHeldBs: String(source.guaranteeHeldBs ?? ''),
      refundDueBs: String(source.refundDueBs ?? ''),
    });
    setCashActionError('');
  };

  const handleSubmitLegacyEconomicEdit = async (event) => {
    event.preventDefault();
    const source = legacyEconomicEditModal;
    if (!source?.id || !beginCashSubmit()) return;
    setCashActionError('');
    try {
      await api.inventory.updateLegacyContract(source.id, {
        ...source,
        commercialPendingBs: Math.max(0, toNumber(legacyEconomicEditForm.commercialPendingBs)),
        guaranteePendingBs: Math.max(0, toNumber(legacyEconomicEditForm.guaranteePendingBs)),
        guaranteeHeldBs: Math.max(0, toNumber(legacyEconomicEditForm.guaranteeHeldBs)),
        refundDueBs: Math.max(0, toNumber(legacyEconomicEditForm.refundDueBs)),
        updatedByName: currentUserName,
      });
      await loadLegacyAccountingRows();
      setLegacyEconomicEditModal(null);
      setCashActionFeedback(`Contrato ${source.contractCode} actualizado.`);
    } catch (error) {
      setCashActionError(error.message || 'No se pudo editar el contrato rezagado.');
    } finally {
      endCashSubmit();
    }
  };

  const openCollectAction = (row) => {
    const contractReference = row.contractCode || row.orderCode;
    setCollectModal(row);
    setCollectForm({
      amountBs: String(row.pendingBs ?? ''),
      paymentMethod: 'efectivo',
      paymentAccount: '',
      receipt: '',
      note: row.collectionTarget === 'damage'
        ? `Cobro daños o pérdidas contrato ${contractReference}`
        : row.collectionTarget === 'guarantee_collect'
          ? `Cobro garantía contrato ${contractReference}`
          : row.status === 'Liquidacion'
        ? `Cobro liquidacion contrato ${contractReference}`
        : `Cobro saldo contrato ${contractReference}`,
    });
    setCashActionError('');
    setCashActionFeedback('');
  };

  const renderLegacyFinancialActions = (row) => (
    <div className="bigcash-receivable-actions">
      {toNumber(row.contractPendingBs) > 0.009 ? <button type="button" className="accounting-inline-action" onClick={() => openCollectAction({ ...row, pendingBs: row.contractPendingBs, collectionTarget: 'commercial' })}>Cobrar saldo</button> : null}
      {toNumber(row.damagePendingBs) > 0.009 ? <button type="button" className="accounting-inline-action" onClick={() => openCollectAction({ ...row, pendingBs: row.damagePendingBs, collectionTarget: 'damage' })}>Cobrar daños</button> : null}
      <button type="button" className="accounting-inline-action is-secondary" onClick={() => openLegacyEconomicEdit(row)}>Editar</button>
    </div>
  );

  const closeCollectAction = () => {
    setCollectModal(null);
    setCashActionError('');
  };

  const resolvePrintableCashMovementId = (result, preferredCashBoxType = '') => {
    if (!result) return '';
    if (result.id) return result.id;
    if (result.movement?.id) return result.movement.id;
    const rows = Array.isArray(result.movements) ? result.movements : [];
    if (rows.length === 0) return '';
    const preferred = rows.find((movement) => {
      if (preferredCashBoxType === 'BIG_CASH') return isBigCash(movement);
      if (preferredCashBoxType === 'PETTY_CASH') return isPettyCash(movement);
      return false;
    });
    return preferred?.id || rows[0]?.id || '';
  };

  const buildReceiptLoadingHtml = () => {
    const loaderGifUrl = new URL('/imagenes/recibo-loading.gif', window.location.origin).href;
    return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Generando recibo</title>
  </head>
  <body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a;">
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:32px 24px;text-align:center;">
      <img src="${loaderGifUrl}" alt="Generando recibo" style="width:min(260px,58vw);max-width:260px;height:auto;border-radius:16px;box-shadow:0 10px 24px rgba(15,23,42,.10);background:#ffffff;" />
      <div>
        <strong style="display:block;font-size:22px;line-height:1.2;">Generando recibo...</strong>
        <p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#475569;">Estamos preparando el comprobante. Esto puede tardar unos segundos.</p>
      </div>
    </div>
  </body>
</html>`;
  };

  const openReceiptWindow = () => {
    const printWindow = window.open('', '_blank', 'width=1120,height=760');
    if (!printWindow) {
      throw new Error('Chrome bloqueo la ventana del recibo. Habilita ventanas emergentes para este sitio.');
    }
    printWindow.document.open();
    printWindow.document.write(buildReceiptLoadingHtml());
    printWindow.document.close();
    printWindow.focus();
    return printWindow;
  };

  const writeReceiptWindow = (printWindow, result) => {
    if (!result?.html) {
      throw new Error('No se pudo generar el contenido del recibo.');
    }
    printWindow.document.open();
    printWindow.document.write(result.html);
    printWindow.document.close();
    printWindow.focus();
  };

  const printCashHistoryReport = async ({
    cashBoxType,
    rows,
    title,
    dateFrom = '',
    dateTo = '',
  }) => {
    let printWindow = null;
    try {
      printWindow = openReceiptWindow();
      const result = await api.cash.printHistoryReport({
        cashBoxType,
        movementIds: rows.map((movement) => movement.id),
        movements: rows,
        title,
        dateFrom,
        dateTo,
      });
      writeReceiptWindow(printWindow, result);
    } catch (error) {
      if (printWindow && !printWindow.closed) printWindow.close();
      setCashActionError(error.message || 'No se pudo generar el reporte de caja.');
    }
  };

  const printCashReceipt = async (movementOrId) => {
    const movement = typeof movementOrId === 'object' && movementOrId !== null
      ? movementOrId
      : sortedMovements.find((entry) => entry.id === movementOrId);
    const movementId = movement?.id ?? movementOrId;
    if (!movementId) return;
    const isPersonnelAdvanceMovement =
      normalizeText(movement?.accountingTag) === 'personnel_advance'
      || normalizeText(movement?.category).includes('adelanto');
    const printedByName = isPersonnelAdvanceMovement
      ? getPersonnelAdvanceRegisteredBy(movement)
      : currentUserName;
    let printWindow = null;
    try {
      printWindow = openReceiptWindow();
      const receiptPayload = {
        movementId,
        printedByName,
        movement: movement && typeof movement === 'object' ? movement : null,
      };
      let result = onPrintCashMovementReceipt
        ? await onPrintCashMovementReceipt(receiptPayload)
        : null;
      if (!result?.html) {
        result = await api.printer.printCashMovementReceipt(receiptPayload);
      }
      writeReceiptWindow(printWindow, result);
    } catch (error) {
      if (printWindow && !printWindow.closed) {
        printWindow.close();
      }
      setCashActionError(error.message || 'No se pudo abrir el recibo de caja.');
    }
  };

  const canPrintCashMovement = (movement) => Math.abs(toNumber(movement?.amountBs)) > 0 && !isVoidedCashMovement(movement);
  const canVoidCashMovement = (movement) => canPrintCashMovement(movement);

  const closeVoidReceiptAction = () => {
    setVoidReceiptModal(null);
    setVoidReceiptStep('reason');
    setVoidReceiptReason('');
    setCashActionError('');
  };

  const openVoidReceiptAction = (movement) => {
    if (!movement || !canVoidCashMovement(movement)) return;
    setVoidReceiptModal(movement);
    setVoidReceiptStep('reason');
    setVoidReceiptReason('');
    setVoidReceiptForm({
      amountBs: String(Math.abs(toNumber(movement.amountBs)) || ''),
      description: String(movement.description ?? '').replace(/^Reposicion caja chica:\s*/i, ''),
      category: movement.category || (movement.isInternalTransfer ? 'reposicion_caja_chica' : 'varios'),
      paymentMethod: movement.paymentMethod || 'efectivo',
      paymentAccount: movement.paymentAccount || '',
      responsible: movement.responsible || movement.createdBy || currentUserName,
      receipt: movement.receipt || '',
      notes: movement.notes || '',
      linkedRentalId: movement.linkedRentalId || movement.sourceId || '',
    });
    setCashActionError('');
    setCashActionFeedback('');
  };

  const handleConfirmVoidReason = (event) => {
    event.preventDefault();
    if (!voidReceiptReason.trim()) {
      setCashActionError('Debes indicar el motivo de anulacion.');
      return;
    }
    setCashActionError('');
    setVoidReceiptStep('edit');
  };

  const handleSubmitVoidReplacement = async (event) => {
    event.preventDefault();
    if (!voidReceiptModal) return;
    if (!beginCashSubmit()) return;
    setCashActionError('');
    try {
      const linkedTransportOption = transportContractOptions.find((entry) => entry.rentalId === voidReceiptForm.linkedRentalId) ?? null;
      const isTransportExpense = isPettyCash(voidReceiptModal)
        && (Boolean(linkedTransportOption) || String(voidReceiptForm.category ?? '').toLowerCase() === 'transporte');
      const replacementAmountBs = Math.max(0, toNumber(voidReceiptForm.amountBs));
      const result = await onVoidAndReplaceCashMovementReceipt?.({
        movementId: voidReceiptModal.id,
        reason: voidReceiptReason,
        createdBy: currentUserName,
        replacement: {
          amountBs: replacementAmountBs,
          description: voidReceiptForm.description,
          category: voidReceiptForm.category,
          paymentMethod: voidReceiptForm.paymentMethod,
          paymentAccount: voidReceiptForm.paymentMethod === 'qr' ? voidReceiptForm.paymentAccount : '',
          responsible: voidReceiptForm.responsible || currentUserName,
          receipt: voidReceiptForm.receipt,
          notes: voidReceiptForm.notes,
          linkedRentalId: linkedTransportOption?.rentalId ?? '',
          linkedContractId: linkedTransportOption?.contractId ?? '',
          linkedOrderCode: linkedTransportOption?.orderCode ?? '',
          accountingTag: isTransportExpense ? 'transport_expense' : '',
          transportExpenseBs: isTransportExpense ? replacementAmountBs : 0,
          createdBy: currentUserName,
        },
      });
      if (replacementAmountBs > 0) {
        await printCashReceipt(resolvePrintableCashMovementId(result, isPettyCash(voidReceiptModal) ? 'PETTY_CASH' : 'BIG_CASH'));
        setCashActionFeedback('Recibo anterior anulado y nuevo recibo generado.');
      } else {
        setCashActionFeedback('Movimiento anulado sin generar un recibo de reemplazo.');
      }
      closeVoidReceiptAction();
    } catch (error) {
      setCashActionError(error.message || 'No se pudo anular y reemplazar el recibo.');
    } finally {
      endCashSubmit();
    }
  };

  const pettyFundTimeline = useMemo(() => buildPettyCashFundTimeline(sortedMovements), [sortedMovements]);
  const selectedFundSummary = useMemo(() => fundBoxType === 'PETTY_CASH' ? pettyFundTimeline : buildBigCashFundTimeline(sortedMovements, {
    asOfDate: fundForm.createdAt ? fundForm.createdAt.slice(0, 10) : dailyReportDate,
    reportDate: fundForm.createdAt ? fundForm.createdAt.slice(0, 10) : dailyReportDate,
  }), [fundBoxType, pettyFundTimeline, sortedMovements, fundForm.createdAt, dailyReportDate]);
  const dailyDeliveryCoverage = useMemo(() => getFundDeliveryCoverage(sortedMovements, dailyReportDate), [sortedMovements, dailyReportDate]);
  const fundBoxLabel = fundBoxType === 'PETTY_CASH' ? pettyLabel : 'Caja Grande';
  const modalPendingFundDeliveries = postedMovements.filter(row => row.cashBoxType === fundBoxType
    && row.category === 'entrega_fondos' && row.fundReportStatus !== 'approved');
  const renderPettyFund = (row) => row?.fundBalanceBs == null ? '—' : formatBs(row.fundBalanceBs);
  const renderPettyFlowFund = (row, channel) => {
    const balance = pettyFundTimeline.byMovementId.get(String(row.id));
    const cash = row.fundCashBalanceBs ?? balance?.cashBs;
    const digital = row.fundDigitalBalanceBs ?? balance?.digitalBs;
    const value = channel === 'cash' ? cash : digital;
    return <strong>{value == null ? '—' : formatBs(value)}</strong>;
  };
  const firstPettyFlowRow = pagedPettyExpenseRows.find(row => !isVoidedCashMovement(row) && !isDeletedCashMovement(row));
  const firstPettyFlowBalance = firstPettyFlowRow && pettyFundTimeline.byMovementId.get(String(firstPettyFlowRow.id));
  const pettyOpeningAmount = toNumber(firstPettyFlowRow?.amountBs);
  const pettyOpeningCashMovement = String(firstPettyFlowRow?.paymentMethod || 'efectivo').toLowerCase() === 'efectivo';
  const pettyOpeningBalance = firstPettyFlowRow ? {
    totalBs: toNumber(firstPettyFlowRow.fundBalanceBs ?? firstPettyFlowBalance?.totalBs) - pettyOpeningAmount,
    cashBs: toNumber(firstPettyFlowRow.fundCashBalanceBs ?? firstPettyFlowBalance?.cashBs) - (pettyOpeningCashMovement ? pettyOpeningAmount : 0),
    digitalBs: toNumber(firstPettyFlowRow.fundDigitalBalanceBs ?? firstPettyFlowBalance?.digitalBs) - (pettyOpeningCashMovement ? 0 : pettyOpeningAmount),
  } : null;
  const openFundAction = (kind, box = 'BIG_CASH') => {
    setFundBoxType(box);
    setFundActionError('');
    setFundModal(kind);
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    setFundForm({
      amountBs: '',
      paymentMethod: box === 'PETTY_CASH' ? pettyMethod : 'efectivo',
      paymentAccount: '',
      description: `${kind === 'in' ? 'Ingreso' : 'Entrega'} de fondos de ${box === 'PETTY_CASH' ? pettyLabel : 'Caja Grande'}`,
      createdAt: box === 'BIG_CASH' ? `${dailyReportDate}T23:59` : now.toISOString().slice(0, 16),
      recipientName: '',
      recipientDocument: '',
      notes: '',
    });
  };

  const getFundSnapshotForMovement = useCallback((movement) => {
    const timeline = movement?.cashBoxType === 'PETTY_CASH' ? pettyFundTimeline : fundTimeline;
    const after = timeline.byMovementId.get(String(movement?.id ?? '')) ?? null;
    if (!after) return null;
    const amountBs = toNumber(movement?.amountBs);
    const isCash = normalizePaymentMethod(movement?.paymentMethod) === 'efectivo';
    return {
      before: {
        totalBs: Number((after.totalBs - amountBs).toFixed(2)),
        cashBs: Number((after.cashBs - (isCash ? amountBs : 0)).toFixed(2)),
        digitalBs: Number((after.digitalBs - (!isCash ? amountBs : 0)).toFixed(2)),
      },
      after,
    };
  }, [fundTimeline, pettyFundTimeline]);

  const printFundDeliveryReport = useCallback((movement, explicitSnapshot = null) => {
    if (!movement) return;
    const popup = window.open('', '_blank', 'width=1100,height=850');
    if (!popup) {
      setFundActionError('El navegador bloqueó la ventana del reporte. Habilita ventanas emergentes para imprimir la entrega.');
      return;
    }
    if (movement.cashBoxType === 'BIG_CASH') {
      try {
        const statement = buildFundDeliveryStatement(sortedMovements, movement);
        popup.document.write(buildFundDeliveryDocumentHtml({statement,delivery:movement,labels:row=>({
          customer:getDailyCustomerName(row),reference:getMovementReference(row),nature:getDailyMovementNature(row),
          method:getPaymentMethodLabel(row),user:getMovementUserLabel(row),hour:getHourLabel(resolveCashMovementTimestamp(row)),
        })}));
        popup.document.close();
      } catch (error) { popup.close(); setFundActionError(error.message); }
      return;
    }
    const snapshot = explicitSnapshot ?? getFundSnapshotForMovement(movement);
    const after = snapshot?.after ?? { totalBs: 0, cashBs: 0, digitalBs: 0, accounts: [] };
    const before = snapshot?.before ?? { totalBs: 0, cashBs: 0, digitalBs: 0 };
    const amountBs = Math.abs(toNumber(movement?.amountBs));
    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[char]));
    const method = getPaymentMethodLabel(movement);
    const accountRows = (Array.isArray(after.accounts) ? after.accounts : [])
      .filter((row) => Math.abs(toNumber(row?.amountBs)) > 0.0001)
      .map((row) => `<tr><td>${esc(row.label)}</td><td class="money">${esc(formatBs(row.amountBs))}</td></tr>`).join('');
    const approved = normalizeText(movement?.fundReportStatus) === 'approved';
    popup.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Entrega de fondos ${esc(movement?.receiptCode ?? '')}</title><style>
      @page{size:A4 portrait;margin:12mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;margin:0;font-size:11px;-webkit-print-color-adjust:exact;print-color-adjust:exact}.head{display:flex;justify-content:space-between;gap:20px;border-bottom:3px solid #173a70;padding-bottom:12px}.brand{color:#173a70;font-weight:900;letter-spacing:.08em}.head h1{margin:5px 0 2px;font-size:24px}.meta{text-align:right;line-height:1.6}.status{display:inline-block;border:1px solid ${approved?'#7ac598':'#f0b76b'};background:${approved?'#edf9f1':'#fff8ea'};color:${approved?'#14733b':'#9a5a00'};padding:5px 9px;border-radius:999px;font-weight:800}.summary{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:16px 0}.summary article{border:1px solid #d7e0eb;border-radius:8px;padding:11px}.summary small{display:block;color:#64748b;text-transform:uppercase;font-weight:700}.summary strong{display:block;margin-top:5px;font-size:19px;color:#173a70}.summary .delivery strong{color:#d84a16}.detail{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}.detail div{border:1px solid #dfe6ef;padding:9px}.detail span{display:block;color:#64748b;font-size:9px;text-transform:uppercase;font-weight:700}.detail strong{display:block;margin-top:4px}.composition{margin-top:16px}.composition h2{font-size:14px;color:#173a70;margin:0 0 7px}.composition table{width:100%;border-collapse:collapse}.composition td{border:1px solid #dbe3ed;padding:7px}.money{text-align:right;font-weight:800}.signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:62px}.signature{text-align:center;border-top:1px solid #475569;padding-top:7px;min-height:70px}.signature strong{display:block}.signature small{color:#64748b}.note{margin-top:16px;border:1px solid #dbe3ed;background:#f8fafc;padding:10px;min-height:55px}.toolbar{text-align:right;margin:12px 0}.toolbar button{border:0;border-radius:7px;background:#173a70;color:#fff;padding:9px 14px;font-weight:800}@media print{.toolbar{display:none}}</style></head><body>
      <div class="toolbar"><button onclick="window.print()">Imprimir / guardar PDF</button></div>
      <header class="head"><div><div class="brand">EL COPETÍN · ${movement?.cashBoxType === 'PETTY_CASH' ? pettyLabel.toUpperCase() : 'CAJA GRANDE'}</div><h1>Entrega / rendición de fondos</h1><div>${esc(movement?.receiptCode ?? movement?.receipt ?? 'Sin número')}</div></div><div class="meta"><span class="status">${approved?'APROBADA':'PENDIENTE DE APROBACIÓN'}</span><br>${esc(formatDateTime(movement?.createdAt))}</div></header>
      <section class="summary"><article><small>Fondo antes</small><strong>${esc(formatBs(before.totalBs))}</strong></article><article class="delivery"><small>Total entregado</small><strong>${esc(formatBs(amountBs))}</strong></article><article><small>Fondo restante</small><strong>${esc(formatBs(after.totalBs))}</strong></article></section>
      <section class="detail"><div><span>Medio entregado</span><strong>${esc(method)}</strong></div><div><span>Entregado a</span><strong>${esc(movement?.fundRecipientName || '-')}</strong></div><div><span>Documento / CI</span><strong>${esc(movement?.fundRecipientDocument || '-')}</strong></div><div><span>Registrado por</span><strong>${esc(getMovementUserLabel(movement))}</strong></div><div><span>${movement?.cashBoxType === 'PETTY_CASH' ? 'Saldo restante de esta caja' : 'Efectivo restante'}</span><strong>${esc(formatBs(movement?.cashBoxType === 'PETTY_CASH' ? after.totalBs : after.cashBs))}</strong></div>${movement?.cashBoxType === 'PETTY_CASH' ? '' : `<div><span>Digital restante</span><strong>${esc(formatBs(after.digitalBs))}</strong></div>`}</section>
      <section class="composition"><h2>Composición del fondo restante</h2><table><tbody>${accountRows || '<tr><td>Sin saldo restante</td><td class="money">Bs 0,00</td></tr>'}</tbody></table></section>
      <div class="note"><strong>Observaciones</strong><br>${esc(movement?.notes || 'Sin observaciones.')}</div>
      <section class="signatures"><div class="signature"><strong>ENTREGADO POR</strong><small>${esc(getMovementUserLabel(movement))}</small></div><div class="signature"><strong>RECIBIDO POR</strong><small>${esc(movement?.fundRecipientName || 'Nombre / CI')}</small></div><div class="signature"><strong>APROBADO POR</strong><small>${approved ? esc(movement?.fundApprovedBy || 'Aprobado') : 'Nombre / cargo / firma'}</small></div></section>
    </body></html>`);
    popup.document.close();
  }, [formatBs, formatDateTime, getFundSnapshotForMovement, getMovementUserLabel, sortedMovements, getDailyCustomerName, getMovementReference, getDailyMovementNature, pettyLabel]);

  const openFundHistoryDocument = async (movement) => {
    if (!movement) return;
    const isDelivery = (
      normalizeText(movement?.accountingTag) === 'big_cash_fund_out'
      || normalizeText(movement?.category) === 'entrega_fondos'
    );
    if (isDelivery) {
      printFundDeliveryReport(movement);
      return;
    }
    await printCashReceipt(movement);
  };

  const handleSubmitFundAction = async (event) => {
    event.preventDefault();
    if (!fundModal || fundSubmitting) return;
    const amountBs = Math.max(0, toNumber(fundForm.amountBs));
    const zeroOpening = fundModal === 'in' && fundBoxType === 'PETTY_CASH' && isDigitalPetty && amountBs === 0;
    if (amountBs <= 0 && !zeroOpening) { setFundActionError('Ingresa un monto mayor a cero.'); return; }
    if (fundForm.paymentMethod === 'qr' && !fundForm.paymentAccount) { setFundActionError('Selecciona la cuenta QR.'); return; }
    if (fundModal === 'out' && !String(fundForm.recipientName ?? '').trim()) { setFundActionError('Indica quién recibe los fondos.'); return; }
    setFundSubmitting(true);
    setFundActionError('');
    try {
      const before = {
        totalBs: selectedFundSummary.totalBs,
        cashBs: selectedFundSummary.cashBs,
        digitalBs: selectedFundSummary.digitalBs,
      };
      const created = await onCreateCashMovement?.({
        type: fundModal === 'in' ? 'ingreso' : 'egreso',
        cashBoxType: fundBoxType,
        amountBs,
        description: fundForm.description || `${fundModal === 'in' ? 'Ingreso' : 'Entrega'} de fondos de ${fundBoxLabel}`,
        category: zeroOpening ? 'apertura' : fundModal === 'in' ? 'ingreso_fondos' : 'entrega_fondos',
        accountingTag: zeroOpening ? 'opening_balance' : `${fundBoxType === 'PETTY_CASH' ? 'petty_cash' : 'big_cash'}_fund_${fundModal}`,
        paymentMethod: fundForm.paymentMethod,
        paymentAccount: fundForm.paymentMethod === 'qr' ? fundForm.paymentAccount : '',
        responsible: currentUserName,
        notes: fundForm.notes,
        fundReportStatus: fundModal === 'in' ? 'registered' : 'pending_approval',
        fundRecipientName: fundModal === 'out' ? fundForm.recipientName : '',
        fundRecipientDocument: fundModal === 'out' ? fundForm.recipientDocument : '',
        createdAt: fundForm.createdAt ? new Date(fundForm.createdAt).toISOString() : new Date().toISOString(),
        receiptIssuedAt: fundForm.createdAt ? new Date(fundForm.createdAt).toISOString() : new Date().toISOString(),
        createdBy: currentUserName,
      });
      const movement = created?.movement ?? (Array.isArray(created?.movements) ? created.movements[0] : null);
      if (fundModal === 'out' && movement) {
        const timeline = (fundBoxType === 'PETTY_CASH' ? buildPettyCashFundTimeline : buildBigCashFundTimeline)([...sortedMovements.filter(row => row.id !== movement.id), movement]);
        const after = timeline.byMovementId.get(String(movement.id));
        const signed = toNumber(movement.amountBs);
        const isCash = normalizePaymentMethod(movement.paymentMethod) === 'efectivo';
        const movementBefore = after ? {
          totalBs: Number((after.totalBs - signed).toFixed(2)),
          cashBs: Number((after.cashBs - (isCash ? signed : 0)).toFixed(2)),
          digitalBs: Number((after.digitalBs - (!isCash ? signed : 0)).toFixed(2)),
        } : before;
        printFundDeliveryReport(movement, { before: movementBefore, after: after ?? selectedFundSummary });
      } else if (movement && !zeroOpening) {
        await printCashReceipt(resolvePrintableCashMovementId(created, fundBoxType));
      }
      setFundModal(null);
      setCashActionFeedback(zeroOpening ? 'Apertura en Bs 0 registrada. El saldo existente no cambió.' : fundModal === 'in' ? 'Ingreso de fondos registrado.' : 'Entrega registrada y reporte generado para firma y aprobación.');
    } catch (error) {
      setFundActionError(error?.message || 'No se pudo registrar el movimiento de fondos.');
    } finally {
      setFundSubmitting(false);
    }
  };

  const handleApproveFundDelivery = async (movement) => {
    if (!movement?.id || fundApprovalBusyId) return;
    if (!window.confirm('¿Confirmas que esta entrega de fondos fue recibida y aprobada?')) return;
    setFundApprovalBusyId(String(movement.id));
    setFundActionError('');
    try {
      const result = await onApproveFundDelivery?.({ movementId: movement.id, approvedBy: currentUserName });
      const approved = result?.movement ?? movement;
      printFundDeliveryReport(approved);
    } catch (error) {
      setFundActionError(error?.message || 'No se pudo aprobar la entrega.');
    } finally {
      setFundApprovalBusyId('');
    }
  };

  const handleSubmitCashAction = async (event) => {
    event.preventDefault();
    if (!cashModal || receiptUploading) return;
    if (!beginCashSubmit()) return;
    const completedAction = cashModal;
    setCashActionError('');
    try {
      const amountBs = Math.max(0, toNumber(cashForm.amountBs));
      if (cashModal === 'openPetty') {
        const created = await onOpenCashSession?.({
          openingBigCashBs: 0,
          openingPettyCashBs: amountBs,
          openedBy: currentUserName,
          notes: cashForm.notes || cashForm.description || 'Apertura diaria de caja chica',
        });
        await printCashReceipt(resolvePrintableCashMovementId(created, 'PETTY_CASH'));
        setCashActionFeedback('Caja Chica aperturada desde Caja Grande.');
      } else if (cashModal === 'transfer') {
        const created = await onCreateCashMovement?.({
          type: 'transferencia',
          amountBs,
          description: cashForm.description || 'Reposicion de Caja Chica',
          category: 'reposicion_caja_chica',
          paymentMethod: cashForm.paymentMethod,
          paymentAccount: cashForm.paymentMethod === 'qr' ? cashForm.paymentAccount : '',
          responsible: cashForm.responsible || currentUserName,
          receipt: cashForm.receipt,
          notes: cashForm.notes,
          createdBy: currentUserName,
        });
        await printCashReceipt(resolvePrintableCashMovementId(created, 'BIG_CASH'));
        setCashActionFeedback('Reposicion registrada en Caja Grande y Caja Chica.');
      } else if (cashModal === 'expense') {
        const linkedTransportOption = transportContractOptions.find((entry) => entry.rentalId === cashForm.linkedRentalId) ?? null;
        const isTransportExpense = Boolean(linkedTransportOption) || String(cashForm.category ?? '').toLowerCase() === 'transporte';
        if (editingPettyExpense) {
          await onUpdatePettyExpense?.({
            movementId: editingPettyExpense.id,
            createdAt: new Date(cashForm.createdAt).toISOString(),
            amountBs,
            description: cashForm.description,
            category: cashForm.category === resolvePettyExpenseCategory(editingPettyExpense, customPettyCategories).id ? editingPettyExpense.category : cashForm.category,
            paymentMethod: cashForm.paymentMethod,
            paymentAccount: cashForm.paymentMethod === 'qr' ? cashForm.paymentAccount : '',
            responsible: cashForm.responsible,
            beneficiaryName: cashForm.responsible,
            receipt: cashForm.receipt,
          receiptAttachment: cashForm.receiptAttachment ?? null,
            notes: cashForm.notes,
            reason: 'Corrección de movimiento desde Caja Chica.',
          });
          setCashActionFeedback('Movimiento de Caja Chica actualizado.');
        } else {
        const created = await onCreateCashMovement?.({
          type: 'egreso',
          cashBoxType: 'PETTY_CASH',
          createdAt: new Date(cashForm.createdAt).toISOString(),
          amountBs,
          description: cashForm.description,
          category: cashForm.category,
          paymentMethod: cashForm.paymentMethod,
          paymentAccount: cashForm.paymentMethod === 'qr' ? cashForm.paymentAccount : '',
          responsible: cashForm.responsible,
          beneficiaryName: cashForm.responsible,
          receipt: cashForm.receipt,
          receiptAttachment: cashForm.receiptAttachment ?? null,
          notes: cashForm.notes,
          linkedRentalId: linkedTransportOption?.rentalId ?? '',
          linkedContractId: linkedTransportOption?.contractId ?? '',
          linkedOrderCode: linkedTransportOption?.orderCode ?? '',
          accountingTag: isTransportExpense ? 'transport_expense' : '',
          transportExpenseBs: isTransportExpense ? amountBs : 0,
          createdBy: currentUserName,
        });
        await printCashReceipt(resolvePrintableCashMovementId(created, 'PETTY_CASH'));
        setCashActionFeedback('Gasto registrado en Caja Chica.');
        }
      } else if (cashModal === 'advance') {
        const employee = personnelEmployees.find((entry) => String(entry.id) === String(cashForm.employeeId)) ?? null;
        if (!employee) {
          throw new Error('Selecciona un trabajador existente del modulo Personal.');
        }
        const employeeName = String(employee.fullName ?? '').trim();
        const documentId = String(employee.documentId ?? '').trim();
        const requestDate = cashForm.requestDate || selectedDate;
        if (!documentId) {
          throw new Error('El trabajador seleccionado no tiene carnet registrado en Personal.');
        }
        const created = await onCreateCashMovement?.({
          type: 'egreso',
          cashBoxType: 'PETTY_CASH',
          amountBs,
          description: `Adelanto de sueldo - ${employeeName}`,
          category: 'adelanto_personal',
          paymentMethod: pettyMethod,
          paymentAccount: isDigitalPetty ? cashForm.paymentAccount : '',
          responsible: employeeName,
          receipt: documentId ? `CI ${documentId}` : '',
          notes: `Fecha de solicitud: ${formatDate(requestDate)} | CI: ${documentId}${cashForm.notes ? ` | ${cashForm.notes}` : ''}`,
          accountingTag: 'personnel_advance',
          createdBy: currentUserName,
          createdByName: currentUserName,
          userName: currentUserName,
        });
        await printCashReceipt(created?.movement ?? created ?? resolvePrintableCashMovementId(created, 'PETTY_CASH'));
        setCashActionFeedback('Adelanto registrado en Caja Chica y recibo generado.');
      } else if (cashModal === 'debt') {
        const debtKind = normalizeCashDebtKind(cashForm.debtKind);
        let linkedMovementResult = null;
        let linkedMovementId = '';
        let linkedMovementReceipt = '';
        if (debtKind === 'lia_reimbursement') {
          linkedMovementResult = await onCreateCashMovement?.({
            type: 'egreso',
            cashBoxType: 'PETTY_CASH',
            amountBs,
            description: cashForm.description,
            category: cashForm.category || 'reembolso_sra_lia',
            paymentMethod: cashForm.paymentMethod,
            paymentAccount: cashForm.paymentMethod === 'qr' ? cashForm.paymentAccount : '',
            responsible: cashForm.responsible || 'SRA. LIA',
            receipt: cashForm.receipt,
            notes: cashForm.notes,
            accountingTag: 'lia_reimbursement_debt',
            createdBy: currentUserName,
          });
          linkedMovementId = resolvePrintableCashMovementId(linkedMovementResult, 'PETTY_CASH');
          const movement = linkedMovementResult?.movement
            ?? (Array.isArray(linkedMovementResult?.movements) ? linkedMovementResult.movements.find((entry) => entry.id === linkedMovementId) : null);
          linkedMovementReceipt = movement?.receiptCode ?? movement?.receipt ?? '';
          await printCashReceipt(linkedMovementId);
        }
        await onCreateCashDebt?.({
          description: cashForm.description,
          personName: debtKind === 'lia_reimbursement' ? (cashForm.responsible || 'SRA. LIA') : cashForm.responsible,
          amountBs,
          debtDate: cashForm.debtDate || selectedDate,
          dueDate: cashForm.dueDate || null,
          debtKind,
          category: cashForm.category,
          sourceMovementId: linkedMovementId,
          sourceMovementReceipt: linkedMovementReceipt,
          cashBoxType: 'PETTY_CASH',
          paymentMethod: pettyMethod,
          pettyCashChannel: pettyChannel,
          paymentAccount: cashForm.paymentAccount,
          notes: cashForm.notes,
          createdBy: currentUserName,
        });
        setCashActionFeedback(debtKind === 'lia_reimbursement'
          ? 'Gasto descontado de Caja Chica y reembolso registrado por cobrar a Sra. Lia.'
          : 'Deuda registrada. No afecta el saldo hasta que se pague.');
      } else if (cashModal === 'payDebt') {
        const paid = await onPayCashDebt?.({
          debtId: cashForm.debtId,
          amountBs,
          paymentDate: selectedDate,
          paymentAccount: cashForm.paymentAccount,
          pettyCashChannel: pettyChannel,
          paymentMethod: cashForm.paymentMethod,
          notes: cashForm.notes,
          paidBy: currentUserName,
          createdBy: currentUserName,
        });
        await printCashReceipt(resolvePrintableCashMovementId(paid, 'PETTY_CASH'));
        setCashActionFeedback('Pago de deuda registrado en Caja Chica.');
      } else if (cashModal === 'supplierLoan') {
        const loan = [...supplierLoanRows, ...pagedSupplierLoanRows].find((entry) => String(entry.id) === String(cashForm.supplierLoanId));
        if (!loan) {
          throw new Error('Selecciona el prestamo de proveedor que vas a pagar.');
        }
        if (amountBs < loan.totalBs) {
          throw new Error(`El pago debe cubrir el total del prestamo: ${formatBs(loan.totalBs)}.`);
        }
        const created = await onCreateCashMovement?.({
          type: 'egreso',
          cashBoxType: 'PETTY_CASH',
          amountBs,
          description: cashForm.description || `Pago proveedor ${loan.supplierName}`,
          category: 'pago_proveedor',
          paymentMethod: cashForm.paymentMethod,
          paymentAccount: cashForm.paymentMethod === 'qr' ? cashForm.paymentAccount : '',
          responsible: loan.supplierName || cashForm.responsible || currentUserName,
          receipt: cashForm.receipt || loan.loanCode,
          notes: cashForm.notes || `Prestamo ${loan.loanCode} | Contrato ${loan.reference} | ${loan.itemSummary || 'Items de proveedor'}`,
          accountingTag: 'supplier_loan_payment',
          sourceId: loan.id,
          sourceType: 'supplier_loan',
          linkedRentalId: loan.sourceRentalId ?? '',
          linkedContractId: loan.sourceContractId ?? '',
          linkedOrderCode: loan.sourceOrderCode ?? '',
          createdBy: currentUserName,
        });
        await onUpdateSupplierLoanStatus?.({ id: loan.id, status: 'liquidado' });
        await printCashReceipt(resolvePrintableCashMovementId(created, 'PETTY_CASH'));
        setCashActionFeedback('Prestamo de proveedor pagado desde Caja Chica.');
      } else if (cashModal === 'income') {
        const created = await onCreateCashMovement?.({
          type: 'ingreso',
          cashBoxType: 'BIG_CASH',
          amountBs,
          description: cashForm.description,
          category: cashForm.category || 'ingreso_manual',
          paymentMethod: cashForm.paymentMethod,
          paymentAccount: cashForm.paymentMethod === 'qr' ? cashForm.paymentAccount : '',
          responsible: cashForm.responsible || currentUserName,
          receipt: cashForm.receipt,
          notes: cashForm.notes,
          createdBy: currentUserName,
        });
        await printCashReceipt(resolvePrintableCashMovementId(created, 'BIG_CASH'));
        setCashActionFeedback('Ingreso registrado en Caja Grande.');
      } else if (cashModal === 'closePetty') {
        await onCloseCashSession?.({
          countedBigCashBs: bigCashBalanceBs,
          countedPettyCashBs: amountBs,
          closedBy: currentUserName,
          notes: cashForm.notes || cashForm.description || 'Cierre diario de caja chica',
        });
        setCashActionFeedback('Caja Chica cerrada y saldo devuelto a Caja Grande.');
      }
      closeCashAction();
      const sectorToRefresh = {
        expense: 'expenses',
        advance: 'advances',
        debt: 'debts',
        payDebt: 'debts',
        supplierLoan: 'suppliers',
      }[completedAction];
      if (sectorToRefresh) {
        const filters = sectorToRefresh === 'expenses'
          ? { category: pettyCashTypeFilter, query: pettyCashQuery }
          : {};
        void loadPettySector(sectorToRefresh, { filters });
      }
    } catch (error) {
      setCashActionError(error.message || 'No se pudo completar la operacion.');
    } finally {
      endCashSubmit();
    }
  };

  const handleDeleteCashDebt = async (debt) => {
    if (!debt || !canManageCash) return;
    const confirmed = window.confirm(`Eliminar ${debt.code || 'esta deuda'}? Esta accion solo quitara el registro de deuda.`);
    if (!confirmed) return;
    setDebtActionMenuId('');
    setCashActionError('');
    try {
      await onDeleteCashDebt?.({ debtId: debt.id, deletedBy: currentUserName });
      setCashActionFeedback('Deuda eliminada correctamente.');
      void loadPettySector('debts');
    } catch (error) {
      setCashActionError(error.message || 'No se pudo eliminar la deuda.');
    }
  };

  const handleSubmitCollectAction = async (event) => {
    event.preventDefault();
    if (!collectModal) return;
    if (!beginCashSubmit()) return;
    setCashActionError('');
    try {
      const amountBs = Math.max(0, toNumber(collectForm.amountBs));
      const result = collectModal.isLegacy
        ? await api.inventory.settleLegacyContract(collectModal.legacyId, {
          target: collectModal.collectionTarget || 'commercial',
          amountBs,
          paymentMethod: collectForm.paymentMethod,
          paymentAccount: collectForm.paymentMethod === 'qr' ? collectForm.paymentAccount : '',
          receipt: collectForm.receipt,
          notes: collectForm.note,
          createdBy: currentUserName,
        })
        : await onCollectReceivable?.({
        rentalId: collectModal.id,
        amountBs,
        collectionTarget: collectModal.collectionTarget || 'balance',
        collectionBreakdown: collectModal.collectionTarget === 'damage'
          ? [{ target: 'damage', amountBs: Math.max(0, toNumber(collectForm.amountBs)) }]
          : undefined,
        paymentMethod: collectForm.paymentMethod,
        paymentAccount: collectForm.paymentMethod === 'qr' ? collectForm.paymentAccount : '',
        receipt: collectForm.receipt,
        note: collectForm.note,
        createdBy: currentUserName,
      });
      await printCashReceipt(resolvePrintableCashMovementId(result, 'BIG_CASH'));
      if (collectModal.isLegacy) await loadLegacyAccountingRows();
      setCashActionFeedback('Cobro registrado en Caja Grande.');
      closeCollectAction();
    } catch (error) {
      setCashActionError(error.message || 'No se pudo registrar el cobro.');
    } finally {
      endCashSubmit();
    }
  };

  const openGuaranteeRefund = (row) => {
    if (row && !row.isMoneyHeld) {
      setCashActionError('Esta garantía figura como debe: no hay dinero recibido para devolver.');
      return;
    }
    if (row && !row.isReadyToReturn) {
      setCashActionError('Todavía no se puede devolver esta garantía: primero debe volver el material.');
      return;
    }
    if (!row) return;
    setCashActionError('');
    setGuaranteeRefundForm({
      paymentMethod: row.refundDefaultMethod || 'efectivo',
      paymentAccount: row.refundDefaultMethod === 'qr' ? row.refundDefaultAccount : '',
      note: '',
    });
    setGuaranteeRefundModal(row);
  };

  const closeGuaranteeRefund = () => {
    if (isSubmittingCash) return;
    setGuaranteeRefundModal(null);
    setGuaranteeRefundForm({ paymentMethod: 'efectivo', paymentAccount: '', note: '' });
  };

  const handleReturnGuarantee = async (event) => {
    event?.preventDefault?.();
    const row = guaranteeRefundModal;
    if (!row || !beginCashSubmit()) return;
    if (guaranteeRefundForm.paymentMethod === 'qr' && !guaranteeRefundForm.paymentAccount) {
      setCashActionError('Selecciona la cuenta QR desde la que se devolverá la garantía.');
      endCashSubmit();
      return;
    }
    setCashActionError('');
    try {
      const created = row.isLegacy
        ? await api.inventory.settleLegacyContract(row.legacyId, {
          target: 'guarantee_refund',
          amountBs: row.refundableBs,
          paymentMethod: guaranteeRefundForm.paymentMethod,
          paymentAccount: guaranteeRefundForm.paymentMethod === 'qr' ? guaranteeRefundForm.paymentAccount : '',
          notes: guaranteeRefundForm.note,
          createdBy: currentUserName,
        })
        : await onCreateCashMovement?.({
        type: 'egreso',
        cashBoxType: 'BIG_CASH',
        amountBs: row.refundableBs,
        description: `Devolucion garantia: ${row.customerName}`,
        category: 'garantia_devuelta_manual',
        paymentMethod: guaranteeRefundForm.paymentMethod,
        paymentAccount: guaranteeRefundForm.paymentMethod === 'qr' ? guaranteeRefundForm.paymentAccount : '',
        responsible: currentUserName,
        receipt: '',
        notes: guaranteeRefundForm.note || `Devolucion de garantia del contrato ${row.contractCode}`,
        linkedRentalId: row.rentalId,
        linkedContractId: row.contractId,
        linkedOrderCode: row.orderCode,
        accountingTag: 'guarantee_refund',
        createdBy: currentUserName,
      });
      await printCashReceipt(resolvePrintableCashMovementId(created, 'BIG_CASH'));
      if (row.isLegacy) await loadLegacyAccountingRows();
      setCashActionFeedback(`Garantía devuelta para contrato ${row.contractCode}.`);
      setGuaranteeRefundModal(null);
      setGuaranteeRefundForm({ paymentMethod: 'efectivo', paymentAccount: '', note: '' });
    } catch (error) {
      setCashActionError(error.message || 'No se pudo devolver la garantía.');
    } finally {
      endCashSubmit();
    }
  };

  const getCashModalTitle = () => {
    if (cashModal === 'openPetty') return 'Aperturar Caja Chica';
    if (cashModal === 'transfer') return 'Egreso de Caja Grande a Caja Chica';
    if (cashModal === 'expense') return editingPettyExpense ? (Number(editingPettyExpense.amountBs) > 0 ? `Editar ingreso de ${pettyLabel}` : `Editar gasto de ${pettyLabel}`) : `Registrar gasto de ${pettyLabel}`;
    if (cashModal === 'advance') return 'Registrar adelanto de personal';
    if (cashModal === 'debt') return 'Registrar deuda';
    if (cashModal === 'payDebt') return 'Pagar deuda';
    if (cashModal === 'supplierLoan') return 'Pagar proveedor';
    if (cashModal === 'income') return 'Registrar ingreso de Caja Grande';
    if (cashModal === 'closePetty') return 'Cerrar Caja Chica';
    return 'Movimiento de caja';
  };

  const renderReceiptActions = (movement) => {
    if (isDeletedCashMovement(movement)) {
      return (
        <div className="cash-receipt-status">
          <span className="cash-receipt-voided">Eliminado</span>
          {movement.deletionReason ? <small title={movement.deletionReason}>{movement.deletionReason}</small> : null}
        </div>
      );
    }
    if (isVoidedCashMovement(movement)) {
      return (
        <div className="cash-receipt-status">
          <span className="cash-receipt-voided">Anulado</span>
          {movement.voidReason ? <small title={movement.voidReason}>{movement.voidReason}</small> : null}
        </div>
      );
    }
    if (movement.digitalContractReflection) return <div className="cash-receipt-status"><button type="button" className="section-link blue" onClick={() => printCashReceipt(movement)}>Ver recibo</button><small>Contrato · editar desde Económico</small></div>;
    if (!canPrintCashMovement(movement)) {
      return <span className="cash-receipt-muted">Sin recibo</span>;
    }
    const isActivePettyExpense = isPettyCash(movement)
      && Number(movement?.amountBs ?? 0) !== 0
      && !movement?.isInternalTransfer;
    if (isActivePettyExpense) {
      return (
        <div className="petty-debt-actions">
          <div className="petty-debt-menu">
            <button
              type="button"
              className="petty-debt-menu-button"
              aria-label={`Opciones del movimiento ${movement.description || movement.id}`}
              onClick={() => setPettyExpenseActionMenuId((current) => current === movement.id ? '' : movement.id)}
            >
              ⋮
            </button>
            {pettyExpenseActionMenuId === movement.id ? (
              <div className="petty-debt-menu-popover">
                <button type="button" onClick={() => { setPettyExpenseActionMenuId(''); printCashReceipt(movement); }}>
                  Recibo
                </button>
                {(
                  <button type="button" onClick={() => { setPettyExpenseActionMenuId(''); openEditPettyExpense(movement); }}>
                    Editar
                  </button>
                )}
                {canManageCash ? (
                  <button type="button" onClick={() => { setPettyExpenseActionMenuId(''); handleDeletePettyExpenseAction(movement); }}>
                    Eliminar
                  </button>
                ) : null}
                <button type="button" onClick={() => { setPettyExpenseActionMenuId(''); openVoidReceiptAction(movement); }}>
                  Anular
                </button>
              </div>
            ) : null}
          </div>
        </div>
      );
    }
    return (
      <div className="cash-receipt-actions">
        <button
          type="button"
          className="cash-receipt-action"
          onClick={() => printCashReceipt(movement)}
          title="Previsualizar recibo"
        >
          Recibo
        </button>
        <button
          type="button"
          className="cash-receipt-action danger"
          onClick={() => openVoidReceiptAction(movement)}
          title="Anular recibo y generar reemplazo"
        >
          Anular
        </button>
      </div>
    );
  };

  const renderBigCashListModal = () => {
    if (!bigCashListModal) return null;
    const buildMovementConfig = ({ title, subtitle, rows }) => ({
      title,
      subtitle,
      rows,
      colSpan: 8,
      searchText: (movement) => [
        movement.description,
        getMovementReference(movement),
        movement.responsible,
        movement.createdBy,
        getMovementUserLabel(movement),
        movement.receipt,
        movement.receiptCode,
        movement.createdAt,
        movement.amountBs,
      ].join(' '),
      renderHeader: () => (
        <tr>
          <th>Fecha</th>
          <th>Concepto</th>
          <th>Referencia</th>
          <th>Metodo</th>
          <th>Ingreso</th>
          <th>Retiro</th>
          <th>Usuario</th>
          <th />
        </tr>
      ),
      renderRow: (movement) => {
        const meta = getBigCashMovementType(movement);
        const paymentMeta = getPaymentMethodMeta(movement.paymentMethod);
        return (
          <tr key={movement.id} className={isVoidedCashMovement(movement) ? 'cash-row-voided' : ''}>
            <td style={{ verticalAlign: 'top' }}><strong style={{ display: 'block' }}>{formatDate(movement.createdAt)}</strong><small style={{ display: 'block' }}>{getHourLabel(movement.createdAt)}</small></td>
            <td><strong>{movement.description}</strong></td>
            <td>{getMovementReference(movement)}</td>
            <td><span className={`payment-method-pill ${paymentMeta.className}`}>{getPaymentMethodLabel(movement)}</span></td>
            <td className="amount">{meta.income}</td>
            <td className="negative amount">{meta.withdrawal}</td>
            <td><span className="bigcash-user-label">{getMovementUserLabel(movement)}</span></td>
            <td>
                          {canPrintCashMovement(movement)
                            ? <button type="button" className="accounting-inline-action" onClick={() => printCashReceipt(movement)}>Recibo</button>
                            : <span className="cash-receipt-muted">Sin recibo</span>}
                        </td>
          </tr>
        );
      },
    });
    const modalConfig = {
      balanceMovements: buildMovementConfig({
        title: 'Movimientos del total fisico',
        subtitle: 'Movimientos de Caja Grande del periodo seleccionado.',
        rows: periodBigCashRows,
      }),
      dayIncome: buildMovementConfig({
        title: 'Ingresos cobrados del dia',
        subtitle: `Recibos cobrados el ${formatDate(selectedDate)}.`,
        rows: dayBigCashIncomeRows,
      }),
      monthIncome: buildMovementConfig({
        title: 'Ingresos cobrados del mes',
        subtitle: `Recibos cobrados del ${formatDate(monthStartDate)} al ${formatDate(selectedDate)}.`,
        rows: monthBigCashIncomeRows,
      }),
      guaranteeReceipts: buildMovementConfig({
        title: 'Recibos de garantias retenidas',
        subtitle: 'Ingresos de garantia registrados en Caja Grande.',
        rows: bigCashGuaranteeRows,
      }),
      monthTransfers: buildMovementConfig({
        title: 'Retiros a Caja Chica del mes',
        subtitle: `Reposiciones enviadas a Caja Chica del ${formatDate(monthStartDate)} al ${formatDate(selectedDate)}.`,
        rows: monthBigCashTransferRows,
      }),
      receivables: {
        title: 'Contratos por cobrar',
        subtitle: 'Saldos pendientes organizados por contrato, cliente, responsable y fecha del evento.',
        rows: pendingReceivableRows,
        colSpan: 7,
        searchText: (row) => [
          row.contractCode,
          row.orderCode,
          row.customerName,
          row.responsibleName,
          row.eventDate,
          row.pendingBs,
          formatPendingReturnItems(row.pendingReturnItems),
        ].join(' '),
        renderHeader: () => (
          <tr>
            <th>Contrato</th>
            <th>Cliente</th>
            <th>Responsable</th>
            <th>Fecha evento</th>
            <th>Ítems por devolver</th>
            <th>A cobrar</th>
            <th />
          </tr>
        ),
        renderRow: (row) => (
          <tr key={row.id}>
            <td><strong>{row.contractCode}</strong></td>
            <td>{row.customerName}</td>
            <td>{row.responsibleName}</td>
            <td>{formatDate(row.eventDate)}</td>
            <td style={{ whiteSpace: 'normal' }}>{formatPendingReturnItems(row.pendingReturnItems)}</td>
            <td className="amount">
              <strong>{formatBs(row.pendingBs)}</strong>
              <small>Contrato {formatBs(row.contractPendingBs)} · Transporte {formatBs(row.transportPendingBs)} · Daños {formatBs(row.damagePendingBs)}</small>
            </td>
            <td>{row.isLegacy ? renderLegacyFinancialActions(row) : <button type="button" className="accounting-inline-action" onClick={() => openCollectAction(row)}>Cobrar</button>}</td>
          </tr>
        ),
        monthlyBrowser: true,
        getMonthKey: (row) => getMonthKey(row.eventDate),
      },
      guarantees: {
        title: 'Garantías pendientes y por devolver',
        subtitle: 'Separa lo acordado, pagado, aplicado, devuelto y todavía pendiente por contrato.',
        rows: guaranteesToReturnRows,
        colSpan: 12,
        searchText: (row) => [
          row.contractCode,
          row.orderCode,
          row.customerName,
          row.responsibleName,
          row.eventDate,
          row.statusLabel,
          row.paymentMethodLabel,
          row.guaranteePaidBs,
          row.appliedBs,
          row.refundableBs,
          row.unvalidatedBs,
        ].join(' '),
        renderHeader: () => (
          <tr>
            <th>Contrato</th>
            <th>Cliente</th>
            <th>Responsable</th>
            <th>Fecha evento</th>
            <th>Situación</th>
            <th>Acordada</th>
            <th>Pagada</th>
            <th>Aplicado</th>
            <th>Ya devuelto</th>
            <th>Saldo por devolver</th>
            <th>Falta pagar</th>
            <th />
          </tr>
        ),
        renderRow: (row) => (
          <tr key={row.id}>
            <td><strong>{row.contractCode}</strong><small>{row.orderCode}</small></td>
            <td>{row.customerName}</td>
            <td>{row.responsibleName}</td>
            <td>{formatDate(row.eventDate)}</td>
            <td><span className={`bigcash-status-pill ${row.isReadyToReturn ? 'ready' : 'waiting'}`}>{row.statusLabel}</span></td>
            <td className="amount">{formatBs(row.declaredBs)}</td>
            <td className="amount">{formatBs(row.guaranteePaidBs)}<small>{row.paymentMethodLabel}</small></td>
            <td className="amount">{formatBs(row.appliedBs)}</td>
            <td className="amount">{formatBs(row.refundedBs)}</td>
            <td className="amount"><strong>{formatBs(row.refundableBs)}</strong></td>
            <td className="amount">{formatBs(row.unvalidatedBs)}</td>
            <td>
              <button
                type="button"
                className="accounting-inline-action"
                onClick={() => openGuaranteeRefund(row)}
                disabled={!row.isReadyToReturn || !row.isMoneyHeld || isSubmittingCash}
                title={row.isMoneyHeld ? 'Devolver garantía y generar recibo' : 'Garantía pendiente de cobro, no hay dinero para devolver'}
              >
                {row.isReadyToReturn && row.isMoneyHeld ? 'Devolver' : row.isMoneyHeld ? 'No listo' : 'Sin dinero'}
              </button>
            </td>
          </tr>
        ),
        monthlyBrowser: true,
        getMonthKey: (row) => getMonthKey(row.eventDate),
      },
      movements: buildMovementConfig({
        title: 'Movimientos de Caja Grande',
        subtitle: 'Historial completo filtrado por el periodo actual.',
        rows: filteredBigCashRows,
      }),
    }[bigCashListModal];

    if (!modalConfig) return null;
    const normalizedQuery = normalizeText(bigCashListQuery);
    const searchedRows = normalizedQuery
      ? modalConfig.rows.filter((row) => normalizeText(modalConfig.searchText(row)).includes(normalizedQuery))
      : modalConfig.rows;
    const shouldShowMonthlyBrowser = Boolean(modalConfig.monthlyBrowser);
    const availableYears = shouldShowMonthlyBrowser
      ? [...new Set(modalConfig.rows.map((row) => modalConfig.getMonthKey(row).slice(0, 4)).filter(Boolean))]
        .sort((a, b) => Number(b) - Number(a))
      : [];
    const monthCounts = shouldShowMonthlyBrowser
      ? searchedRows.reduce((counts, row) => {
        const monthKey = modalConfig.getMonthKey(row);
        if (!monthKey) return counts;
        counts.set(monthKey, (counts.get(monthKey) ?? 0) + 1);
        return counts;
      }, new Map())
      : new Map();
    const selectedMonthHasRows = shouldShowMonthlyBrowser && bigCashListMonth
      ? monthCounts.has(bigCashListMonth)
      : false;
    const activeMonth = selectedMonthHasRows ? bigCashListMonth : '';
    const modalRows = activeMonth
      ? searchedRows.filter((row) => modalConfig.getMonthKey(row) === activeMonth)
      : searchedRows;

    return (
      <div className="accounting-modal-backdrop" onClick={() => setBigCashListModal(null)}>
        <section className="accounting-modal bigcash-list-modal" onClick={(event) => event.stopPropagation()}>
          <header>
            <div>
              <h3>{modalConfig.title}</h3>
              <small>{modalConfig.subtitle}</small>
            </div>
            <button type="button" className="modal-close" onClick={() => setBigCashListModal(null)}>×</button>
          </header>
          <div className="bigcash-list-toolbar">
            <label>
              <MiniIcon kind="search" />
              <input
                value={bigCashListQuery}
                onChange={(event) => {
                  setBigCashListQuery(event.target.value);
                  setBigCashListMonth('');
                }}
                placeholder="Buscar por contrato, cliente, responsable, fecha o monto..."
              />
            </label>
            <span>{modalRows.length} de {modalConfig.rows.length} registros</span>
          </div>
          {shouldShowMonthlyBrowser ? (
            <div className="bigcash-month-browser">
              <div className="bigcash-month-browser-head">
                <strong>{activeMonth ? `Mostrando ${getMonthLabel(activeMonth)} ${activeMonth.slice(0, 4)}` : 'Todos los meses'}</strong>
                <button type="button" className={!activeMonth ? 'active' : ''} onClick={() => setBigCashListMonth('')}>
                  Todos <span>{searchedRows.length}</span>
                </button>
              </div>
              <div className="bigcash-month-years">
                {availableYears.map((year) => (
                  <section className="bigcash-month-year" key={year}>
                    <h4>{year}</h4>
                    <div className="bigcash-month-grid">
                      {MONTH_SHORT_LABELS.map((label, index) => {
                        const monthKey = `${year}-${String(index + 1).padStart(2, '0')}`;
                        const count = monthCounts.get(monthKey) ?? 0;
                        const isActive = activeMonth === monthKey;
                        return (
                          <button
                            type="button"
                            key={monthKey}
                            className={isActive ? 'active' : ''}
                            onClick={() => count > 0 && setBigCashListMonth(monthKey)}
                            disabled={count === 0}
                            title={count > 0 ? `${count} registros en ${label} ${year}` : `Sin registros en ${label} ${year}`}
                          >
                            <span>{label}</span>
                            <strong>{count}</strong>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          ) : null}
          <div className="bigcash-table-wrap">
            <table className="accounting-table bigcash-table">
              <thead>{modalConfig.renderHeader()}</thead>
              <tbody>
                {modalRows.map(modalConfig.renderRow)}
                {modalRows.length === 0 ? (
                  <tr><td colSpan={modalConfig.colSpan}><p className="status">No hay registros para mostrar.</p></td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  };

  const renderPettyHistoryModal = () => {
    if (!isPettyHistoryOpen) return null;
    return (
      <div className="accounting-modal-backdrop" onClick={() => setIsPettyHistoryOpen(false)}>
        <section className="accounting-modal petty-history-modal" onClick={(event) => event.stopPropagation()}>
          <header>
            <div>
              <h3>Historial completo de {pettyLabel}</h3>
              <small>Ingresos de fondos, gastos, recibos anulados y movimientos vinculados.</small>
            </div>
            <button type="button" className="orders-modal-close" onClick={() => setIsPettyHistoryOpen(false)}>x</button>
          </header>

          <div className="petty-history-summary-strip">
            <article>
              <small>Ingresos de fondos validas</small>
              <strong className="value-green">{formatBs(pettyHistorySummary.repositionsBs)}</strong>
            </article>
            <article>
              <small>Gastos validos</small>
              <strong className="value-orange">- {formatBs(pettyHistorySummary.expensesBs)}</strong>
            </article>
            <article>
              <small>Neto del filtro</small>
              <strong className={pettyHistorySummary.netBs < 0 ? 'value-orange' : 'value-blue'}>{formatBs(pettyHistorySummary.netBs)}</strong>
            </article>
            <article>
              <small>Anulados / eliminados</small>
              <strong>{pettyHistorySummary.voidedCount + (pettyHistorySummary.deletedCount ?? 0)}</strong>
            </article>
          </div>

          {pettyHistoryLoading ? <p className="status">Cargando únicamente el historial de Caja Chica...</p> : null}
          {pettyHistoryError ? <p className="status error">{pettyHistoryError}</p> : null}

          <div className="petty-history-filters">
            <label>
              Desde
              <input
                type="date"
                value={pettyHistoryFilters.dateFrom}
                onChange={(event) => setPettyHistoryFilters((current) => ({ ...current, dateFrom: event.target.value }))}
              />
            </label>
            <label>
              Hasta
              <input
                type="date"
                value={pettyHistoryFilters.dateTo}
                onChange={(event) => setPettyHistoryFilters((current) => ({ ...current, dateTo: event.target.value }))}
              />
            </label>
            <label>
              Movimiento
              <select
                value={pettyHistoryFilters.movement}
                onChange={(event) => setPettyHistoryFilters((current) => ({ ...current, movement: event.target.value }))}
              >
                <option value="all">Todos</option>
                <option value="reposition">Ingresos de fondos</option>
                <option value="expense">Gastos</option>
                <option value="transport">Gastos de transporte</option>
                <option value="voided">Anulados / eliminados</option>
              </select>
            </label>
            <label>
              Tipo de gasto
              <select
                value={pettyHistoryFilters.category}
                onChange={(event) => setPettyHistoryFilters((current) => ({ ...current, category: event.target.value }))}
              >
                <option value="all">Todos</option>
                {pettyExpenseCategories.map((category) => (
                  <option key={category.id} value={category.className}>{category.label}</option>
                ))}
                <option value="supplier">Proveedor</option>
                <option value="other">Sin clasificar</option>
              </select>
            </label>
            <label className="petty-history-search">
              Buscar
              <input
                value={pettyHistoryFilters.query}
                onChange={(event) => setPettyHistoryFilters((current) => ({ ...current, query: event.target.value }))}
                placeholder="Concepto, proveedor, recibo, contrato..."
              />
            </label>
            <button
              type="button"
              className="ghost-button"
              onClick={() => setPettyHistoryFilters({ dateFrom: '', dateTo: '', movement: 'all', category: 'all', query: '' })}
            >
              Limpiar
            </button>
          </div>

          <div className="petty-history-report-bar">
            <span>Periodo rapido:</span>
            <button type="button" onClick={() => applyPettyHistoryPeriod('day')}>Dia</button>
            <button type="button" onClick={() => applyPettyHistoryPeriod('week')}>Semana</button>
            <button type="button" onClick={() => applyPettyHistoryPeriod('month')}>Mes</button>
            <button
              type="button"
              className="primary-button"
              disabled={filteredPettyHistoryRows.length === 0}
              onClick={() => printCashHistoryReport({
                cashBoxType: 'PETTY_CASH',
                rows: filteredPettyHistoryRows,
                title: `Libro de ${pettyLabel}`,
                dateFrom: pettyHistoryFilters.dateFrom,
                dateTo: pettyHistoryFilters.dateTo,
              })}
            >
              <MiniIcon kind="report" />
              Imprimir reporte
            </button>
          </div>

          <div className="petty-history-modal-table-wrap">
            <table className="accounting-table petty-history-modal-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Movimiento</th>
                  <th>Concepto</th>
                  <th>Destino / beneficiario</th>
                  <th>Registrado por</th>
                  <th>Tipo</th>
                  <th>Referencia</th>
                  <th>Monto</th>
                  <th>Recibo</th><th>Fondo</th>
                </tr>
              </thead>
              <tbody>
                {!pettyHistoryError ? filteredPettyHistoryRows.map((movement) => {
                  const isVoided = isVoidedCashMovement(movement) || isDeletedCashMovement(movement);
                  return (
                    <tr key={`petty-history-${movement.id}`} className={isVoided ? 'cash-row-voided' : ''}>
                      <td>
                        <strong>{formatDate(movement.createdAt)}</strong>
                        <small>{getLongHourLabel(movement.createdAt)}</small>
                      </td>
                      <td>
                        <span className={`petty-history-kind ${movement.historyKind}`}>
                          {movement.deletedAt ? 'Eliminado' : isVoided ? 'Anulado' : movement.historyLabel}
                        </span>
                      </td>
                      <td>
                        <strong>{movement.description || '-'}</strong>
                        {movement.deletedAt ? <small>Eliminado: {movement.deletionReason || 'Sin motivo registrado'}</small> : isVoided && movement.voidReason ? <small>Anulado: {movement.voidReason}</small> : null}
                      </td>
                      <td>{getCashMovementBeneficiary(movement) || '-'}</td>
                      <td>{getCashMovementRegistrant(movement)}</td>
                      <td><span className={`petty-category ${movement.historyCategory.className}`}>{movement.historyCategory.label}</span></td>
                      <td>{movement.historyReference}{movement.receiptAttachment?.url ? <small><a href={movement.receiptAttachment.url} target="_blank" rel="noopener noreferrer">Ver comprobante</a></small> : null}</td>
                      <td>
                        <b className={movement.historyKind === 'expense' ? 'value-orange' : 'value-green'}>
                          {movement.historyKind === 'expense' ? '- ' : '+ '}
                          {formatBs(movement.historyAmountBs)}
                        </b>
                      </td>
                      <td>{renderReceiptActions(movement)}</td><td className="petty-fund-cell">{isVoided ? '—' : renderPettyFlowFund(movement, isDigitalPetty ? 'digital' : 'cash')}</td>
                    </tr>
                  );
                }) : null}
                {!pettyHistoryLoading && !pettyHistoryError && filteredPettyHistoryRows.length === 0 ? (
                  <tr><td colSpan={10}><p className="status">No hay movimientos con esos filtros.</p></td></tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <footer>
            <small>Mostrando {pettyHistoryRows.length} de {pettyHistoryMeta.total} movimientos históricos.</small>
            {pettyHistoryMeta.hasMore ? (
              <button
                type="button"
                className="ghost-button"
                disabled={pettyHistoryLoading}
                onClick={() => loadPettyHistoryPage({ append: true, offset: pettyHistoryRows.length, filters: pettyHistoryFilters })}
              >
                {pettyHistoryLoading ? 'Cargando...' : 'Ver 80 más'}
              </button>
            ) : null}
            <button type="button" className="primary-button" onClick={() => setIsPettyHistoryOpen(false)}>Cerrar</button>
          </footer>
        </section>
      </div>
    );
  };

  const renderCashModals = () => (
    <>
      {supplierContractPreview ? (
        <div className="orders-modal-backdrop" onClick={() => setSupplierContractPreview(null)}>
          <div className="orders-modal orders-preview-modal" onClick={(event) => event.stopPropagation()}>
            <header className="orders-modal-head">
              <div><h3>{supplierContractPreview.title}</h3><p>Contrato vinculado al subalquiler seleccionado.</p></div>
              <button type="button" className="orders-modal-close" onClick={() => setSupplierContractPreview(null)}>x</button>
            </header>
            <div className="orders-preview-body"><iframe title={supplierContractPreview.title} srcDoc={supplierContractPreview.html} className="orders-document-frame" /></div>
            <footer className="orders-modal-foot"><button type="button" className="ghost-button" onClick={() => setSupplierContractPreview(null)}>Cerrar</button></footer>
          </div>
        </div>
      ) : null}
      {renderPettyHistoryModal()}
      {cashActionFeedback ? <p className="status success accounting-floating-feedback">{cashActionFeedback}</p> : null}
      {cashActionError && !cashModal && !collectModal && !voidReceiptModal && !guaranteeRefundModal ? <p className="status error accounting-floating-feedback">{cashActionError}</p> : null}
      {voidReceiptModal ? (
        <div className="accounting-modal-backdrop" onClick={closeVoidReceiptAction}>
          {voidReceiptStep === 'reason' ? (
            <form className="accounting-modal accounting-void-receipt-modal" onSubmit={handleConfirmVoidReason} onClick={(event) => event.stopPropagation()}>
              <header>
                <div>
                  <h3>Anular recibo {voidReceiptModal.receiptCode || ''}</h3>
                  <small>El recibo anterior quedara visible como anulado con su motivo.</small>
                </div>
                <button type="button" className="orders-modal-close" onClick={closeVoidReceiptAction}>x</button>
              </header>
              <section className="accounting-void-summary">
                <span><small>Concepto</small><strong>{voidReceiptModal.description}</strong></span>
                <span><small>Monto</small><strong>{formatBs(Math.abs(toNumber(voidReceiptModal.amountBs)))}</strong></span>
              </section>
              <label>
                Motivo de anulacion
                <textarea
                  rows={4}
                  value={voidReceiptReason}
                  onChange={(event) => setVoidReceiptReason(event.target.value)}
                  placeholder="Ej: error en monto, referencia incorrecta, responsable equivocado..."
                  required
                />
              </label>
              {cashActionError ? <p className="status error">{cashActionError}</p> : null}
              <footer>
                <button type="button" className="ghost-button" onClick={closeVoidReceiptAction}>Cancelar</button>
                <button type="submit" className="primary-button">Continuar a editar</button>
              </footer>
            </form>
          ) : (
            <form className="accounting-modal accounting-movement-form accounting-void-receipt-modal" onSubmit={handleSubmitVoidReplacement} onClick={(event) => event.stopPropagation()}>
              <header>
                <div>
                  <h3>Nuevo recibo de reemplazo</h3>
                  <small>Se generara con nueva serie. El anterior conserva su numero y anulacion.</small>
                </div>
                <button type="button" className="orders-modal-close" onClick={closeVoidReceiptAction}>x</button>
              </header>
              <div className="accounting-form-grid two">
                <label>
                  Monto (Bs)
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={voidReceiptForm.amountBs}
                    onChange={(event) => setVoidReceiptForm((current) => ({ ...current, amountBs: event.target.value }))}
                    required
                  />
                </label>
                <label>
                  Metodo
                  <select disabled={isPettyView} value={voidReceiptForm.paymentMethod} onChange={(event) => setVoidReceiptForm((current) => ({ ...current, paymentMethod: event.target.value, paymentAccount: event.target.value === 'qr' ? current.paymentAccount : '' }))}>
                    <option value="efectivo">Efectivo</option>
                    <option value="qr">QR</option>
                    <option value="transferencia">Transferencia</option>
                    <option value="otro">Otro</option>
                  </select>
                </label>
              </div>
              {voidReceiptForm.paymentMethod === 'qr' ? (
                <label>
                  Cuenta destino QR
                  <select value={voidReceiptForm.paymentAccount} onChange={(event) => setVoidReceiptForm((current) => ({ ...current, paymentAccount: event.target.value }))} required>
                    <option value="">Seleccionar cuenta</option>
                    {(isPettyView ? PETTY_DIGITAL_ACCOUNTS : QR_ACCOUNT_OPTIONS).map((account) => <option key={account} value={account}>{account}</option>)}
                  </select>
                </label>
              ) : null}
              <label>
                Concepto
                <input
                  value={voidReceiptForm.description}
                  onChange={(event) => setVoidReceiptForm((current) => ({ ...current, description: event.target.value }))}
                  required
                />
              </label>
              <div className="accounting-form-grid two">
                <label>
                  Categoria
                  <input
                    value={voidReceiptForm.category}
                    onChange={(event) => setVoidReceiptForm((current) => ({ ...current, category: event.target.value }))}
                  />
                </label>
                <label>
                  Responsable / destino
                  <input
                    value={voidReceiptForm.responsible}
                    onChange={(event) => setVoidReceiptForm((current) => ({ ...current, responsible: event.target.value }))}
                    placeholder="Persona, proveedor o destino"
                  />
                </label>
              </div>
              <label>
                Comprobante / referencia
                <input
                  value={voidReceiptForm.receipt}
                  onChange={(event) => setVoidReceiptForm((current) => ({ ...current, receipt: event.target.value }))}
                  placeholder={isPettyView && !isDigitalPetty ? "Recibo, factura, nota interna..." : "Recibo, factura, QR, nota interna..."}
                />
              </label>
              {isPettyCash(voidReceiptModal) ? (
                <label>
                  Enlazar gasto de transporte
                  <select
                    value={voidReceiptForm.linkedRentalId}
                    onChange={(event) => setVoidReceiptForm((current) => ({ ...current, linkedRentalId: event.target.value }))}
                  >
                    <option value="">Sin enlace a contrato</option>
                    {transportContractOptions.map((option) => (
                      <option key={option.rentalId} value={option.rentalId}>
                        {option.orderCode}{option.contractCode ? ` | ${option.contractCode}` : ''} - {option.customerName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label>
                Nota
                <textarea
                  rows={3}
                  value={voidReceiptForm.notes}
                  onChange={(event) => setVoidReceiptForm((current) => ({ ...current, notes: event.target.value }))}
                />
              </label>
              <p className="accounting-void-reason-note"><strong>Motivo de anulacion:</strong> {voidReceiptReason}</p>
              {cashActionError ? <p className="status error">{cashActionError}</p> : null}
              <footer>
                <button type="button" className="ghost-button" onClick={() => setVoidReceiptStep('reason')}>Volver</button>
                <button type="submit" className="primary-button" disabled={isSubmittingCash}>
                  {isSubmittingCash
                    ? 'Procesando...'
                    : Math.max(0, toNumber(voidReceiptForm.amountBs)) > 0
                      ? 'Anular y generar nuevo'
                      : 'Anular sin reemplazo'}
                </button>
              </footer>
            </form>
          )}
        </div>
      ) : null}
      {cashModal ? (
        <div className="accounting-modal-backdrop" onClick={cashModal === 'expense' ? undefined : closeCashAction}>
          <form className={`accounting-modal accounting-movement-form ${cashModal === 'advance' ? 'is-advance' : ''} ${cashModal === 'expense' ? 'is-expense' : ''}`} onSubmit={handleSubmitCashAction} onClick={(event) => event.stopPropagation()}>
            <header>
              <div>
                <h3>{getCashModalTitle()}</h3>
                <small>
                  {cashModal === 'income'
                    ? 'Los ingresos manuales entran a Caja Grande.'
                    : cashModal === 'debt'
                    ? 'Registra una deuda por pagar o un gasto ya salido que debe reembolsar Sra. Lia.'
                    : cashModal === 'payDebt'
                    ? 'El pago sale de Caja Chica y genera recibo.'
                    : cashModal === 'supplierLoan'
                    ? 'El pago al proveedor sale de Caja Chica y deja el prestamo liquidado.'
                    : cashModal === 'advance'
                    ? 'El adelanto sale solo de Caja Chica y genera un recibo firmado.'
                    : cashModal === 'expense'
                    ? (editingPettyExpense && Number(editingPettyExpense.amountBs) > 0 ? 'Corrige el ingreso registrado en Caja Chica.' : 'Los gastos salen de la Caja Chica abierta.')
                    : cashModal === 'closePetty'
                    ? 'El saldo contado vuelve a Caja Grande al cerrar.'
                    : 'Se descuenta de Caja Grande, se registra recibo de egreso y el monto queda disponible en Caja Chica.'}
                </small>
              </div>
              <button type="button" className="orders-modal-close" onClick={closeCashAction}>x</button>
            </header>

            {cashModal === 'payDebt' ? (
              <label>
                Deuda a pagar
                <select
                  value={cashForm.debtId}
                  onChange={(event) => {
                    const debt = pendingCashDebts.find((entry) => entry.id === event.target.value);
                    setCashForm((current) => ({
                      ...current,
                      debtId: event.target.value,
                      amountBs: debt ? String(Number(debt.balanceBs ?? debt.amountBs ?? 0)) : current.amountBs,
                      description: debt?.description ?? current.description,
                      responsible: debt?.personName ?? current.responsible,
                    }));
                  }}
                  required
                >
                  <option value="">Seleccionar deuda pendiente</option>
                  {pendingCashDebts.map((debt) => (
                    <option key={debt.id} value={debt.id}>
                      {debt.code} - {debt.description} - saldo {formatBs(debt.balanceBs)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {cashModal === 'supplierLoan' ? (
              <label>
                Prestamo de proveedor
                <select
                  value={cashForm.supplierLoanId}
                  onChange={(event) => {
                    const loan = pendingSupplierLoanRows.find((entry) => entry.id === event.target.value);
                    setCashForm((current) => ({
                      ...current,
                      supplierLoanId: event.target.value,
                      amountBs: loan ? String(Number(loan.totalBs ?? 0)) : current.amountBs,
                      description: loan ? `Pago proveedor ${loan.supplierName} - ${loan.loanCode}` : current.description,
                      responsible: loan?.supplierName ?? current.responsible,
                      receipt: loan?.loanCode ?? current.receipt,
                      notes: loan ? `Contrato ${loan.reference} | ${loan.itemSummary || 'Items de proveedor'}` : current.notes,
                    }));
                  }}
                  required
                >
                  <option value="">Seleccionar prestamo pendiente</option>
                  {pendingSupplierLoanRows.map((loan) => (
                    <option key={loan.id} value={loan.id}>
                      {loan.loanCode} - {loan.supplierName} - {loan.reference} - {formatBs(loan.totalBs)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {cashModal === 'advance' ? (
              <section className="petty-advance-form">
                <div className="petty-advance-picker">
                  <label className="petty-advance-search">
                    Buscar o escribir nombre
                    <input
                      value={advancePeopleQuery}
                      onChange={(event) => {
                        const value = event.target.value;
                        setAdvancePeopleQuery(value);
                        void loadAdvancePersonnelOptions(value);
                        setCashForm((current) => ({
                          ...current,
                          employeeId: '',
                          responsible: value,
                          description: value.trim() ? `Adelanto de sueldo - ${value.trim()}` : 'Adelanto de sueldo',
                        }));
                      }}
                      placeholder="Nombre, apellido, CI o cargo"
                      autoComplete="off"
                    />
                  </label>

                  <div className="petty-advance-results" role="listbox" aria-label="Personal para adelanto">
                    {filteredAdvanceEmployees.map((employee) => {
                      const isSelected = String(cashForm.employeeId) === String(employee.id);
                      return (
                        <button
                          key={employee.id}
                          type="button"
                          className={`petty-advance-person ${isSelected ? 'selected' : ''}`}
                          onClick={() => handleAdvanceEmployeeChange(employee.id)}
                        >
                          <strong>{employee.fullName}</strong>
                          <span>{employee.documentId ? `CI ${employee.documentId}` : 'CI pendiente'} · {employee.position || employee.department || 'Personal'}</span>
                        </button>
                      );
                    })}
                    {advancePersonnelLoading ? (
                      <p className="petty-advance-empty">Cargando personal...</p>
                    ) : null}
                    {!advancePersonnelLoading && filteredAdvanceEmployees.length === 0 ? (
                      <p className="petty-advance-empty">No hay coincidencias en Personal.</p>
                    ) : null}
                    {advancePersonnelError ? (
                      <p className="petty-advance-empty">{advancePersonnelError}</p>
                    ) : null}
                  </div>

                  {cashForm.employeeId || cashForm.responsible ? (
                    <div className="petty-advance-selected">
                      <small>{cashForm.employeeId ? 'Personal seleccionado' : 'Nuevo personal para registrar'}</small>
                      <strong>{cashForm.responsible || advancePeopleQuery}</strong>
                    </div>
                  ) : null}
                </div>
                <div className="accounting-form-grid two">
                  <label>
                    Fecha de solicitud
                    <input
                      type="date"
                      value={cashForm.requestDate}
                      onChange={(event) => setCashForm((current) => ({ ...current, requestDate: event.target.value }))}
                      required
                    />
                  </label>
                  <label>
                    Numero de carnet
                    <input
                      value={cashForm.documentId}
                      onChange={(event) => setCashForm((current) => ({ ...current, documentId: event.target.value }))}
                      placeholder="CI del trabajador"
                      required
                    />
                  </label>
                </div>
              </section>
            ) : null}

            {cashModal === 'debt' ? (
              <section className="petty-debt-kind-panel">
                <label>
                  Tipo de deuda
                  <select
                    value={cashForm.debtKind}
                    onChange={(event) => {
                      const debtKind = normalizeCashDebtKind(event.target.value);
                      setCashForm((current) => ({
                        ...current,
                        debtKind,
                        category: debtKind === 'lia_reimbursement' ? 'reembolso_sra_lia' : 'deuda_por_pagar',
                        responsible: debtKind === 'lia_reimbursement' ? (current.responsible || 'SRA. LIA') : current.responsible,
                      }));
                    }}
                  >
                    <option value="payable">Deuda por pagar despues</option>
                    <option value="lia_reimbursement">Gasto pagado por Caja Chica / cobrar a Sra. Lia</option>
                  </select>
                </label>
                <p>
                  {normalizeCashDebtKind(cashForm.debtKind) === 'lia_reimbursement'
                    ? 'Este registro descuenta Caja Chica ahora y queda pendiente de reembolso.'
                    : 'Este registro solo queda pendiente; Caja Chica se descuenta cuando se pague.'}
                </p>
              </section>
            ) : null}

            <div className="accounting-form-grid two">
              <label>
                {cashModal === 'advance' ? 'Monto a solicitar (Bs)' : 'Monto (Bs)'}
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={cashForm.amountBs}
                  onChange={(event) => setCashForm((current) => ({ ...current, amountBs: event.target.value }))}
                  required
                />
              </label>
              <label className={cashModal === 'advance' ? 'is-readonly-method' : ''}>
                Metodo
                <select
                  value={isPettyView ? pettyMethod : cashModal === 'advance' ? 'efectivo' : cashForm.paymentMethod}
                  onChange={(event) => setCashForm((current) => ({ ...current, paymentMethod: event.target.value, paymentAccount: event.target.value === 'qr' ? current.paymentAccount : '' }))}
                  disabled={isPettyView || cashModal === 'advance'}
                >
                  {isPettyView ? <option value={pettyMethod}>{isDigitalPetty ? 'QR' : 'Efectivo'}</option> : <>
                  <option value="efectivo">Efectivo</option><option value="qr">QR</option>
                  <option value="transferencia">Transferencia</option><option value="otro">Otro</option></>}
                </select>
              </label>
            </div>
            {cashModal === 'expense' ? <label className="petty-expense-date">Fecha y hora del gasto
              <input type="datetime-local" value={cashForm.createdAt || ''} onChange={event => setCashForm(current => ({ ...current, createdAt: event.target.value }))} required />
            </label> : null}
            {(cashModal !== 'advance' || isDigitalPetty) && cashForm.paymentMethod === 'qr' ? (
              <label>
                Cuenta destino QR
                <select value={cashForm.paymentAccount} onChange={(event) => setCashForm((current) => ({ ...current, paymentAccount: event.target.value }))} required>
                  <option value="">Seleccionar cuenta</option>
                  {(isPettyView ? PETTY_DIGITAL_ACCOUNTS : QR_ACCOUNT_OPTIONS).map((account) => <option key={account} value={account}>{account}</option>)}
                </select>
              </label>
            ) : null}

            {cashModal !== 'closePetty' && cashModal !== 'advance' ? (
              <>
                <label>
                  Concepto
                  <input
                    value={cashForm.description}
                    onChange={(event) => setCashForm((current) => ({ ...current, description: event.target.value }))}
                    placeholder={
                      cashModal === 'expense'
                        ? 'Ej: almuerzo, taxi, reparacion, sueldo...'
                        : cashModal === 'debt'
                        ? 'Ej: deuda pendiente por compra, prestamo o servicio'
                        : cashModal === 'supplierLoan'
                        ? 'Pago de prestamo de proveedor'
                        : cashModal === 'transfer'
                        ? 'Ej: reposicion para gastos operativos'
                        : cashModal === 'payDebt'
                        ? 'Detalle del pago de deuda'
                        : 'Detalle del movimiento'
                    }
                    required={cashModal !== 'openPetty'}
                  />
                </label>
                <div className="accounting-form-grid two">
                  <label>
                    Categoria
                    <select onContextMenu={cashModal === 'expense' ? (event) => { event.preventDefault(); editPettyCategory(); } : undefined} value={cashForm.category} onChange={(event) => setCashForm((current) => ({ ...current, category: event.target.value }))}>
                      {cashModal === 'expense' ? (
                        <>
                          {editingPettyExpense && !pettyExpenseCategories.some(category => category.id === cashForm.category) ? (
                            <option value={cashForm.category}>{getPettyExpenseCategory(editingPettyExpense).label || cashForm.category}</option>
                          ) : null}
                          {pettyExpenseCategories.map((category) => (
                            <option key={category.id} value={category.id}>{category.label}</option>
                          ))}
                        </>
                      ) : cashModal === 'debt' || cashModal === 'payDebt' ? (
                        <>
                          <option value="deuda_por_pagar">Deuda por pagar</option>
                          <option value="reembolso_sra_lia">Reembolso Sra. Lia</option>
                          {pettyExpenseCategories.map((category) => (
                            <option key={category.id} value={category.id}>{category.label}</option>
                          ))}
                        </>
                      ) : cashModal === 'supplierLoan' ? (
                        <>
                          <option value="pago_proveedor">Pago proveedor</option>
                          <option value="prestamo_proveedor">Prestamo proveedor</option>
                        </>
                      ) : cashModal === 'transfer' ? (
                        <>
                          <option value="reposicion_caja_chica">Reposicion caja chica</option>
                          <option value="fondo_operativo">Fondo operativo</option>
                          <option value="ajuste_caja_chica">Ajuste caja chica</option>
                        </>
                      ) : (
                        <>
                          <option value="ingreso_manual">Ingreso manual</option>
                          <option value="ajuste">Ajuste</option>
                        </>
                      )}
                    </select>
                    {cashModal === 'expense' ? <div className="petty-category-create">
                      {!newPettyCategoryOpen ? <div className="petty-category-inline-actions"><button type="button" className="ghost-button" onClick={() => { setEditingPettyCategoryId(null); setNewPettyCategoryName(''); setNewPettyCategoryOpen(true); setPettyCategoryError(''); }}>+ Crear categoría</button><button type="button" className="ghost-button" onClick={editPettyCategory}>Editar categoría</button><button type="button" className="ghost-button" disabled={receiptUploading || isSubmittingCash} onClick={() => receiptFileRef.current?.click()}>{receiptUploading ? 'Subiendo...' : 'Adjuntar comprobante'}</button></div> : <>
                        <input aria-label="Nombre de la nueva categoría" maxLength={80} value={newPettyCategoryName} onChange={event => setNewPettyCategoryName(event.target.value)} placeholder="Nombre de la categoría" disabled={pettyCategoryBusy} />
                        <div className="petty-category-create-actions">
                          <button type="button" className="primary-button" disabled={pettyCategoryBusy || !newPettyCategoryName.trim()} onClick={() => void savePettyCategory()}>{pettyCategoryBusy ? 'Guardando...' : 'Guardar categoría'}</button>
                          <button type="button" className="ghost-button" disabled={pettyCategoryBusy} onClick={() => setNewPettyCategoryOpen(false)}>Cancelar</button>
                        </div>
                      </>}
                      {pettyCategoryError ? <span className="status error" role="alert">{pettyCategoryError}</span> : null}
                    </div> : null}
                    {cashModal === 'expense' ? <>
                      <input ref={receiptFileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden onChange={attachCashReceipt} aria-label="Adjuntar comprobante" />
                      {cashForm.receiptAttachment ? <div className="petty-receipt-attachment"><span>{cashForm.receiptAttachment.name} ({(cashForm.receiptAttachment.bytes / 1024 / 1024).toFixed(2)} MB)</span><a href={cashForm.receiptAttachment.url} target="_blank" rel="noopener noreferrer">Ver comprobante</a><button type="button" className="ghost-button" disabled={receiptUploading || isSubmittingCash} onClick={() => setCashForm(current => ({ ...current, receiptAttachment: null }))}>Quitar adjunto</button></div> : <small>Imagen o PDF, máximo 8 MB. Se vincula al guardar el movimiento.</small>}
                    </> : null}
                  </label>
                  <label>
                    {cashModal === 'debt'
                      ? normalizeCashDebtKind(cashForm.debtKind) === 'lia_reimbursement'
                        ? 'Quien debe reembolsar'
                        : 'A quien se debe'
                      : cashModal === 'supplierLoan' ? 'Proveedor' : cashModal === 'expense' ? 'Destino / beneficiario' : 'Responsable / destino'}
                    <input
                      value={cashForm.responsible}
                      onChange={(event) => setCashForm((current) => ({ ...current, responsible: event.target.value }))}
                      placeholder={cashModal === 'debt' || cashModal === 'supplierLoan' ? 'Persona, proveedor o entidad' : 'Persona, proveedor o destino'}
                    />
                  </label>
                </div>
                {cashModal === 'expense' ? <label>Responsable del registro<input value={editingPettyExpense ? getCashMovementRegistrant(editingPettyExpense) : currentUserName} readOnly aria-readonly="true" /><small>Usuario que registró el movimiento.</small></label> : null}
                {cashModal === 'debt' ? (
                  <div className="accounting-form-grid two">
                    <label>
                      Fecha de deuda
                      <input
                        type="date"
                        value={cashForm.debtDate}
                        onChange={(event) => setCashForm((current) => ({ ...current, debtDate: event.target.value }))}
                        required
                      />
                    </label>
                    <label>
                      Fecha límite / vencimiento
                      <input
                        type="date"
                        value={cashForm.dueDate}
                        onChange={(event) => setCashForm((current) => ({ ...current, dueDate: event.target.value }))}
                      />
                    </label>
                  </div>
                ) : null}
                <label>
                  Comprobante / referencia
                  <input
                    value={cashForm.receipt}
                    onChange={(event) => setCashForm((current) => ({ ...current, receipt: event.target.value }))}
                    placeholder={isPettyView && !isDigitalPetty ? "Recibo, factura, nota interna..." : "Recibo, factura, QR, nota interna..."}
                  />
                </label>
              </>
            ) : null}

            {cashModal === 'closePetty' ? (
              <div className="accounting-close-preview">
                <span><small>Saldo esperado Caja Chica</small><strong>{formatBs(pettyCashBalanceBs)}</strong></span>
                <span><small>Saldo que vuelve a Caja Grande</small><strong>{formatBs(toNumber(cashForm.amountBs))}</strong></span>
              </div>
            ) : null}

            <label>
              Nota
              <textarea
                rows={3}
                value={cashForm.notes}
                onChange={(event) => setCashForm((current) => ({ ...current, notes: event.target.value }))}
                placeholder="Detalle adicional para auditoria interna"
              />
            </label>

            {cashActionError ? <p className="status error">{cashActionError}</p> : null}

            <footer>
              <button type="button" className="ghost-button" onClick={closeCashAction}>Cancelar</button>
              <button type="submit" className="primary-button" disabled={isSubmittingCash || receiptUploading}>
                {isSubmittingCash
                  ? 'Guardando...'
                  : cashModal === 'advance'
                  ? 'Registrar adelanto y generar recibo'
                  : cashModal === 'payDebt'
                  ? 'Pagar y generar recibo'
                  : cashModal === 'supplierLoan'
                  ? 'Pagar proveedor y generar recibo'
                  : cashModal === 'debt'
                  ? 'Registrar deuda'
                  : 'Guardar movimiento'}
              </button>
            </footer>
          </form>
        </div>
      ) : null}

      {legacyEconomicEditModal ? (
        <div className="accounting-modal-backdrop" onClick={() => !isSubmittingCash && setLegacyEconomicEditModal(null)}>
          <form className="accounting-modal" onSubmit={handleSubmitLegacyEconomicEdit} onClick={(event) => event.stopPropagation()}>
            <header><div><h3>Editar contrato rezagado</h3><small>Contrato {legacyEconomicEditModal.contractCode} | {legacyEconomicEditModal.customerName}</small></div><button type="button" className="orders-modal-close" onClick={() => setLegacyEconomicEditModal(null)}>x</button></header>
            <p className="status">Corrige los saldos históricos iniciales. Los cobros y devoluciones ya registrados conservan su trazabilidad.</p>
            <div className="accounting-form-grid two">
              <label>Saldo comercial original<input type="number" min="0" step="0.01" value={legacyEconomicEditForm.commercialPendingBs} onChange={(event) => setLegacyEconomicEditForm((current) => ({ ...current, commercialPendingBs: event.target.value }))} /></label>
              <label>Garantía por cobrar<input type="number" min="0" step="0.01" value={legacyEconomicEditForm.guaranteePendingBs} onChange={(event) => setLegacyEconomicEditForm((current) => ({ ...current, guaranteePendingBs: event.target.value }))} /></label>
              <label>Garantía retenida<input type="number" min="0" step="0.01" value={legacyEconomicEditForm.guaranteeHeldBs} onChange={(event) => setLegacyEconomicEditForm((current) => ({ ...current, guaranteeHeldBs: event.target.value }))} /></label>
              <label>Garantía por devolver<input type="number" min="0" step="0.01" value={legacyEconomicEditForm.refundDueBs} onChange={(event) => setLegacyEconomicEditForm((current) => ({ ...current, refundDueBs: event.target.value }))} /></label>
            </div>
            {cashActionError ? <p className="status error">{cashActionError}</p> : null}
            <footer><button type="button" className="ghost-button" onClick={() => setLegacyEconomicEditModal(null)}>Cancelar</button><button type="submit" className="primary-button" disabled={isSubmittingCash}>{isSubmittingCash ? 'Guardando...' : 'Guardar corrección'}</button></footer>
          </form>
        </div>
      ) : null}

      {guaranteeRefundModal ? (
        <div className="accounting-modal-backdrop" onClick={closeGuaranteeRefund}>
          <form className="accounting-modal is-collect" onSubmit={handleReturnGuarantee} onClick={(event) => event.stopPropagation()}>
            <header>
              <div>
                <h3>Devolver garantía</h3>
                <small>{guaranteeRefundModal.contractCode} | {guaranteeRefundModal.customerName}</small>
              </div>
              <button type="button" className="orders-modal-close" onClick={closeGuaranteeRefund}>x</button>
            </header>

            <section className="accounting-collect-summary">
              <div className="accounting-verify-money compact">
                <span><small>Garantía pagada</small><strong>{formatBs(guaranteeRefundModal.guaranteePaidBs)}</strong></span>
                <span><small>Método recibido</small><strong>{guaranteeRefundModal.paymentMethodLabel}</strong></span>
                <span><small>Aplicado</small><strong>{formatBs(guaranteeRefundModal.appliedBs)}</strong></span>
                <span><small>Ya devuelto</small><strong>{formatBs(guaranteeRefundModal.refundedBs)}</strong></span>
                <span className="highlight"><small>A devolver</small><strong>{formatBs(guaranteeRefundModal.refundableBs)}</strong></span>
              </div>
            </section>

            <div className="accounting-form-grid two">
              <label>
                Método de devolución
                <select value={guaranteeRefundForm.paymentMethod} onChange={(event) => setGuaranteeRefundForm((current) => ({ ...current, paymentMethod: event.target.value, paymentAccount: event.target.value === 'qr' ? current.paymentAccount : '' }))}>
                  <option value="efectivo">Efectivo</option>
                  <option value="qr">QR</option>
                  <option value="transferencia">Transferencia</option>
                </select>
              </label>
              {guaranteeRefundForm.paymentMethod === 'qr' ? (
                <label>
                  Cuenta QR
                  <select value={guaranteeRefundForm.paymentAccount} onChange={(event) => setGuaranteeRefundForm((current) => ({ ...current, paymentAccount: event.target.value }))} required>
                    <option value="">Seleccionar cuenta</option>
                    {(isPettyView ? PETTY_DIGITAL_ACCOUNTS : QR_ACCOUNT_OPTIONS).map((account) => <option key={account} value={account}>{account}</option>)}
                  </select>
                </label>
              ) : <span />}
            </div>
            <label>
              Nota / referencia
              <textarea rows={3} value={guaranteeRefundForm.note} onChange={(event) => setGuaranteeRefundForm((current) => ({ ...current, note: event.target.value }))} placeholder="Ej. Devolución por QR al titular del contrato" />
            </label>

            {cashActionError ? <p className="status error">{cashActionError}</p> : null}

            <footer>
              <button type="button" className="ghost-button" onClick={closeGuaranteeRefund}>Cancelar</button>
              <button type="submit" className="primary-button" disabled={isSubmittingCash}>
                {isSubmittingCash ? 'Registrando...' : `Devolver ${formatBs(guaranteeRefundModal.refundableBs)}`}
              </button>
            </footer>
          </form>
        </div>
      ) : null}

      {collectModal ? (
        <div className="accounting-modal-backdrop" onClick={closeCollectAction}>
          <form className="accounting-modal is-collect" onSubmit={handleSubmitCollectAction} onClick={(event) => event.stopPropagation()}>
            <header>
              <div>
                <h3>Cobrar en Caja Grande</h3>
                <small>{collectModal.orderCode} | {collectModal.customerName}</small>
              </div>
              <button type="button" className="orders-modal-close" onClick={closeCollectAction}>x</button>
            </header>

            <section className="accounting-collect-summary">
              <div className="accounting-collect-hero">
                <div>
                  <span>{collectModal.status}</span>
                  <strong>{collectModal.customerName}</strong>
                  <small>{collectModal.contractCode || collectModal.orderCode}</small>
                </div>
                <div className="accounting-collect-amount">
                  <small>Por cobrar</small>
                  <strong>{formatBs(collectModal.pendingBs)}</strong>
                </div>
              </div>
              <div className="accounting-verify-money compact">
                <span><small>Total contrato</small><strong>{formatBs(collectModal.totalBs)}</strong></span>
                <span><small>Pagado</small><strong>{formatBs(collectModal.paidBs)}</strong></span>
                <span><small>Garantia retenida</small><strong>{formatBs(collectModal.guaranteeBs)}</strong></span>
                <span className="highlight"><small>Danos / perdidas</small><strong>{formatBs(collectModal.penaltiesBs)}</strong></span>
              </div>
              {collectModal.transportPendingBs > 0 ? (
                <div className="accounting-verify-money compact">
                  <span><small>Contrato por cobrar</small><strong>{formatBs(collectModal.contractPendingBs)}</strong></span>
                  <span><small>Transporte por cobrar</small><strong>{formatBs(collectModal.transportPendingBs)}</strong></span>
                </div>
              ) : null}
            </section>

            <div className="accounting-form-grid two">
              <label>
                Monto a cobrar
                <input
                  type="number"
                  min="0.01"
                  max={collectModal.pendingBs}
                  step="0.01"
                  value={collectForm.amountBs}
                  onChange={(event) => setCollectForm((current) => ({ ...current, amountBs: event.target.value }))}
                  required
                />
              </label>
              <label>
                Metodo
                <select value={collectForm.paymentMethod} onChange={(event) => setCollectForm((current) => ({ ...current, paymentMethod: event.target.value, paymentAccount: event.target.value === 'qr' ? current.paymentAccount : '' }))}>
                  <option value="efectivo">Efectivo</option>
                  <option value="qr">QR</option>
                  <option value="transferencia">Transferencia</option>
                  <option value="otro">Otro</option>
                </select>
              </label>
            </div>
            {collectForm.paymentMethod === 'qr' ? (
              <label>
                Cuenta destino QR
                <select value={collectForm.paymentAccount} onChange={(event) => setCollectForm((current) => ({ ...current, paymentAccount: event.target.value }))} required>
                  <option value="">Seleccionar cuenta</option>
                  {(isPettyView ? PETTY_DIGITAL_ACCOUNTS : QR_ACCOUNT_OPTIONS).map((account) => <option key={account} value={account}>{account}</option>)}
                </select>
              </label>
            ) : null}
            <label>
              Comprobante
              <input value={collectForm.receipt} onChange={(event) => setCollectForm((current) => ({ ...current, receipt: event.target.value }))} />
            </label>
            <label>
              Nota del cobro
              <textarea rows={3} value={collectForm.note} onChange={(event) => setCollectForm((current) => ({ ...current, note: event.target.value }))} />
            </label>

            {cashActionError ? <p className="status error">{cashActionError}</p> : null}

            <footer>
              <button type="button" className="ghost-button" onClick={closeCollectAction}>Cancelar</button>
              <button type="submit" className="primary-button" disabled={isSubmittingCash}>
                {isSubmittingCash ? 'Registrando...' : 'Confirmar cobro'}
              </button>
            </footer>
          </form>
        </div>
      ) : null}
    </>
  );

  const updatePettyWorkspaceRange = (rangeKey, field, value) => {
    setPettyWorkspaceRanges((current) => ({
      ...current,
      [rangeKey]: { ...current[rangeKey], [field]: value },
    }));
  };

  const clearPettyWorkspaceRange = (rangeKey) => {
    setPettyWorkspaceRanges((current) => ({
      ...current,
      [rangeKey]: { dateFrom: '', dateTo: '' },
    }));
  };

  const getReportRangeLabel = (range = {}) => {
    if (!range.dateFrom && !range.dateTo) return 'Todo el historial';
    return `${range.dateFrom ? formatDate(range.dateFrom) : 'Inicio'} al ${range.dateTo ? formatDate(range.dateTo) : 'Hoy'}`;
  };

  const fetchAllPettySectionRows = async (section) => {
    if (isDigitalPetty && section === 'expenses') return digitalLedger.rows;
    const range = pettyWorkspaceRanges[section] ?? {};
    const filters = {
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
      ...(section === 'expenses' ? { category: pettyCashTypeFilter, query: pettyCashQuery } : {}),
    };
    const rows = [];
    let offset = 0;
    let hasMore = true;
    while (hasMore && offset < 10000) {
      const result = await api.cash.getPettySector({ sector: section, offset, limit: 80, channel: pettyChannel, ...filters });
      const pageRows = Array.isArray(result?.rows) ? result.rows : [];
      rows.push(...pageRows);
      hasMore = Boolean(result?.hasMore) && pageRows.length > 0;
      offset += pageRows.length;
    }
    return rows;
  };

  const getBigCashReportDefinition = (section) => {
    if (section === 'summary') return {
      title: 'Resumen de Caja Grande',
      subtitle: 'Movimientos confirmados del período seleccionado.',
      rows: periodBigCashRows,
      columns: [
        ['Fecha', (row) => formatDate(row.createdAt)],
        ['Concepto', (row) => row.description || row.type || '-'],
        ['Referencia', (row) => getMovementReference(row)],
        ['Medio', (row) => getPaymentMethodMeta(row.paymentMethod).label],
        ['Responsable', (row) => row.responsible || row.createdBy || '-'],
        ['Monto', (row) => toNumber(row.amountBs)],
      ],
      range: bigCashWorkspaceRanges.summary,
    };
    if (section === 'accounts') return {
      title: 'Cuentas de Caja Grande', subtitle: 'Ingresos y egresos por cuenta receptora.', rows: accountLedgerData.rows,
      columns: [['Fecha', (r) => formatDate(r.createdAt)], ['Cuenta', (r) => r.accountLabel || r.paymentAccount || 'Caja física'], ['Movimiento', (r) => r.description || '-'], ['Referencia', (r) => r.reference || r.receipt || '-'], ['Ingreso', (r) => toNumber(r.amountBs) > 0 ? toNumber(r.amountBs) : 0], ['Egreso', (r) => toNumber(r.amountBs) < 0 ? Math.abs(toNumber(r.amountBs)) : 0], ['Registrado por', (r) => getCashMovementRegistrant(r)]],
      range: bigCashWorkspaceRanges.accounts,
    };
    if (section === 'receipts') return {
      title: 'Comprobantes de Caja Grande', subtitle: 'Comprobantes y recibos del período seleccionado.', rows: receiptBrowserData.rows,
      columns: [['Fecha', (r) => formatDate(r.createdAt || r.date)], ['Tipo', (r) => r.typeLabel || r.kind || r.type || 'Comprobante'], ['Referencia', (r) => r.receiptCode || r.receipt || r.code || '-'], ['Concepto', (r) => r.description || r.title || '-'], ['Cuenta', (r) => r.accountLabel || r.paymentAccount || '-'], ['Monto', (r) => toNumber(r.amountBs || r.amount)], ['Registrado por', (r) => getCashMovementRegistrant(r)]],
      range: bigCashWorkspaceRanges.receipts,
    };
    if (section === 'receivables') {
      const rows = receivablesView === 'pending' ? visibleReceivableRows : visibleFinalizedReceivableRows;
      return { title: receivablesView === 'pending' ? 'Contratos por cobrar' : 'Contratos cobrados y finalizados', subtitle: 'Control económico de contratos según fecha de evento.', rows,
        columns: [['Contrato', (r) => r.contractCode || r.code || '-'], ['Cliente', (r) => r.customerName || '-'], ['Responsable', (r) => r.responsibleName || '-'], ['Fecha evento', (r) => formatDate(r.eventDate)], ['Total contrato', (r) => toNumber(r.totalBs)], ['Pagado', (r) => toNumber(r.paidBs || r.collectedBs)], ['Saldo', (r) => receivablesView === 'pending' ? toNumber(r.pendingBs) : 0], ['Estado', () => receivablesView === 'pending' ? 'Por cobrar' : 'Finalizado']], range: bigCashWorkspaceRanges.receivables };
    }
    if (section === 'guarantees') {
      const rows = guaranteesView === 'pending' ? visibleGuaranteeRows : visibleReturnedGuaranteeRows;
      return { title: guaranteesView === 'pending' ? 'Garantías pendientes' : 'Garantías devueltas', subtitle: 'Seguimiento de garantías por contrato.', rows,
        columns: [['Contrato', (r) => r.contractCode || '-'], ['Cliente', (r) => r.customerName || '-'], ['Responsable', (r) => r.responsibleName || '-'], ['Fecha evento', (r) => formatDate(r.eventDate)], ['Garantía', (r) => toNumber(r.guaranteeBs || r.guaranteePaidBs)], ['Devuelto', (r) => toNumber(r.refundedBs)], ['Pendiente', (r) => toNumber(r.refundableBs || r.unvalidatedBs)], ['Estado', () => guaranteesView === 'pending' ? 'Pendiente' : 'Devuelta']], range: bigCashWorkspaceRanges.guarantees };
    }
    if (section === 'issues') return { title: returnIssuesView === 'pending' ? 'Daños y faltantes pendientes' : 'Daños y faltantes liquidados', subtitle: 'Resumen por contrato de novedades de recepción.', rows: visibleReturnIssueContractRows,
      columns: [['Contrato', (r) => r.contractCode || '-'], ['OS', (r) => r.orderCode || '-'], ['Cliente', (r) => r.customerName || '-'], ['Responsable', (r) => r.responsibleName || '-'], ['Fecha', (r) => formatDate(r.returnedAt || r.createdAt)], ['Ítems', (r) => toNumber(r.itemCount || r.items?.length)], ['Daños/faltantes', (r) => toNumber(r.totalAffectedQty || r.affectedQty)], ['Monto', (r) => toNumber(r.pendingBs || r.settledBs || r.totalBs)], ['Estado', () => returnIssuesView === 'pending' ? 'Pendiente' : 'Liquidado']], range: bigCashWorkspaceRanges.issues };
    if (section === 'prepaid') return { title: 'Prepago VIP', subtitle: 'Movimientos de crédito prepago del período.', rows: visiblePrepaidRows,
      columns: [['Fecha', (r) => formatDate(r.createdAt)], ['Cliente', (r) => r.customerName || '-'], ['Movimiento', (r) => r.description || '-'], ['Contrato / Orden', (r) => r.reference || '-'], ['Monto', (r) => toNumber(r.amountBs)], ['Saldo', (r) => toNumber(r.balanceAfterBs)]], range: bigCashWorkspaceRanges.prepaid };
    if (section === 'daily') return { title: 'Reporte diario de Caja Grande', subtitle: `Movimientos confirmados del ${formatDate(dailyReportDate)} entre 00:00 y 23:59 (hora Bolivia).`, rows: visibleDailyTableRows,
      columns: DAILY_CASH_COLUMNS.map((column) => [column.label, (row) => row[column.key]]), date: dailyReportDate, guaranteeApplications: dailyGuaranteeApplications, filters: dailyColumnFilters, openingBalance: dailyFundTimeline.openingBalance, range: { dateFrom: dailyReportDate, dateTo: dailyReportDate } };
    if (section === 'voided') return { title: 'Movimientos anulados de Caja Grande', subtitle: 'Historial separado de movimientos anulados.', rows: voidedBigCashRows,
      columns: [['Fecha', (r) => formatDate(r.createdAt)], ['Concepto', (r) => r.description || '-'], ['Referencia', (r) => getMovementReference(r)], ['Medio', (r) => getPaymentMethodMeta(r.paymentMethod).label], ['Responsable', (r) => getCashMovementBeneficiary(r) || '-'], ['Recibo', (r) => r.receiptCode || r.receipt || '-'], ['Monto original', (r) => Math.abs(toNumber(r.amountBs))], ['Motivo anulación', (r) => r.voidReason || '-']], range: bigCashWorkspaceRanges.voided };
    return { title: 'Movimientos de Caja Grande', subtitle: 'Libro de movimientos según filtros actuales.', rows: filteredBigCashRows,
      columns: [['Fecha', (r) => formatDate(r.createdAt)], ['Concepto', (r) => r.description || '-'], ['Referencia', (r) => getMovementReference(r)], ['Tipo', (r) => r.category || r.type || '-'], ['Medio', (r) => getPaymentMethodMeta(r.paymentMethod).label], ['Responsable', (r) => getCashMovementBeneficiary(r) || '-'], ['Recibo', (r) => r.receipt || '-'], ['Monto', (r) => toNumber(r.amountBs)]], range: bigCashWorkspaceRanges.movements };
  };

  const getPettyReportDefinition = async (section) => {
    const rawRows = await fetchAllPettySectionRows(section);
    const range = pettyWorkspaceRanges[section] ?? {};
    if (isDigitalPetty && section === 'expenses') return {
      title: `Caja Digital - ${digitalBank === 'all' ? 'Todos los bancos' : digitalBank}`,
      subtitle: `Saldo actual total digital: ${formatBs(digitalLedger.totalBs)}. Saldos acumulados con historial completo.`, rows: rawRows, range,
      columns: [['Fecha', r => formatDateTime(r.createdAt)], ['Recibo', r => r.receipt || r.receiptCode || '-'], ['Cliente', r => r.customerLabel], ['Referencia', r => r.referenceLabel], ['Concepto', r => r.description], ['Banco', r => r.bank], ['Registrado por', r => getCashMovementRegistrant(r)], ['Ingreso', r => Math.max(0, r.amountBs)], ['Egreso', r => Math.max(0, -r.amountBs)], ['Saldo banco', r => r.bankBalanceBs], ['Saldo total digital', r => r.digitalBalanceBs]],
    };
    if (section === 'expenses') return { title: `Movimientos de ${pettyLabel}`, subtitle: 'Ingresos y egresos propios según filtros actuales.', rows: rawRows,
      columns: [['Fecha', (r) => formatDate(r.createdAt)], ['Concepto', (r) => r.description || '-'], ['Proveedor / Destino', (r) => getCashMovementBeneficiary(r) || '-'], ['Categoría', (r) => getPettyExpenseCategory(r).label], ['Medio / Banco', (r) => getPaymentMethodLabel(r)], ['Comprobante', (r) => r.receipt || '-'], ['Registrado por', (r) => getCashMovementRegistrant(r)], ['Monto', (r) => toNumber(r.amountBs)], ['Fondo', (r) => r.fundBalanceBs ?? '—']], range };
    if (section === 'advances') return { title: 'Adelantos al personal', subtitle: `Adelantos pagados desde ${pettyLabel}.`, rows: rawRows,
      columns: [['Fecha', (r) => formatDate(r.createdAt)], ['Trabajador', (r) => r.responsible || '-'], ['CI', (r) => String(r.receipt || '').replace(/^CI\s*/i, '').trim() || '-'], ['Medio / Banco', (r) => getPaymentMethodLabel(r)], ['Concepto', (r) => r.description || '-'], ['Registrado por', (r) => getPersonnelAdvanceRegisteredBy(r)], ['Monto', (r) => toNumber(r.amountBs)], ['Fondo', (r) => r.fundBalanceBs ?? '—']], range };
    if (section === 'suppliers') {
      const rows = rawRows.map(normalizeSupplierLoanRow);
      return { title: 'Préstamos de proveedores', subtitle: 'Material cubierto por proveedor y control de pagos.', rows,
        columns: [['Préstamo', (r) => r.loanCode || '-'], ['Fecha', (r) => formatDate(r.requestDate)], ['Proveedor', (r) => r.supplierName || '-'], ['Contrato', (r) => r.reference || '-'], ['Cliente', (r) => r.customerName || '-'], ['Ítems', (r) => r.itemSummary || '-'], ['Costo', (r) => toNumber(r.totalBs)], ['Estado', (r) => r.isPaid ? 'Liquidado' : 'Pendiente'], ['Fondo', (r) => r.fundBalanceBs ?? '—']], range };
    }
    return { title: `Deudas de ${pettyLabel}`, subtitle: 'Deudas por pagar y reembolsos registrados.', rows: rawRows,
      columns: [['Código', (r) => r.code || '-'], ['Fecha', (r) => formatDate(r.debtDate || r.createdAt)], ['Tipo', (r) => getCashDebtMeta(r).shortLabel], ['Detalle', (r) => r.description || '-'], ['Responsable', (r) => r.personName || '-'], ['Monto', (r) => toNumber(r.amountBs)], ['Pagado', (r) => toNumber(r.paidBs)], ['Saldo', (r) => toNumber(r.balanceBs ?? r.amountBs)], ['Estado', (r) => toNumber(r.balanceBs ?? r.amountBs) <= 0 ? 'Pagada' : 'Pendiente'], ['Fondo', (r) => r.fundBalanceBs ?? '—']], range };
  };

  const buildReportMatrix = (definition) => {
    const headers = definition.columns.map(([label]) => label);
    const rows = definition.rows.map((row) => definition.columns.map(([, getter]) => getter(row)));
    return { headers, rows };
  };

  const exportAccountingSectionExcel = async (scope, section) => {
    const busyKey = `${scope}-${section}-excel`;
    setAccountingSectionReportBusy(busyKey);
    try {
      const definition = scope === 'petty' ? await getPettyReportDefinition(section) : getBigCashReportDefinition(section);
      const { headers, rows } = buildReportMatrix(definition);
      let workbook;
      if (scope === 'big' && section === 'daily') {
        workbook = await createDailyCashWorkbook(definition);
      } else {
        const excelModule = await import('exceljs');
        const ExcelJS = excelModule.default ?? excelModule;
        workbook = new ExcelJS.Workbook();
        workbook.creator = 'EL COPETÍN';
        workbook.created = new Date();
        const sheet = workbook.addWorksheet('Reporte', { views: [{ state: 'frozen', ySplit: 5 }] });
        sheet.mergeCells(1, 1, 1, headers.length);
        sheet.getCell(1, 1).value = 'EL COPETÍN';
        sheet.getCell(1, 1).font = { bold: true, size: 18, color: { argb: 'FF173A70' } };
        sheet.mergeCells(2, 1, 2, headers.length);
        sheet.getCell(2, 1).value = definition.title;
        sheet.getCell(2, 1).font = { bold: true, size: 14 };
        sheet.mergeCells(3, 1, 3, headers.length);
        sheet.getCell(3, 1).value = `${definition.subtitle} · ${getReportRangeLabel(definition.range)}`;
        sheet.getCell(3, 1).font = { italic: true, color: { argb: 'FF667085' } };
        const headerRow = sheet.getRow(5);
        headerRow.values = headers;
        headerRow.eachCell((cell) => {
          cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF173A70' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        });
        rows.forEach((values, index) => {
          const row = sheet.addRow(values);
          row.alignment = { vertical: 'top', wrapText: true };
          if (index % 2 === 1) row.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7F9FC' } }; });
        });
        sheet.columns.forEach((column, index) => {
          const maxLength = Math.min(42, Math.max(12, headers[index]?.length || 12, ...rows.slice(0, 200).map((row) => String(row[index] ?? '').length)));
          column.width = maxLength + 2;
        });
        sheet.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: headers.length } };
        sheet.pageSetup = { orientation: headers.length > 7 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };
        sheet.headerFooter.oddFooter = '&LEl Copetín&C&P de &N&RDocumento interno';
      }
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${definition.title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-')}-${definition.date || getInputDate()}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      setCashActionError(error?.message || 'No se pudo generar el Excel.');
    } finally {
      setAccountingSectionReportBusy('');
    }
  };

  const printAccountingSectionPdf = async (scope, section) => {
    const busyKey = `${scope}-${section}-pdf`;
    setAccountingSectionReportBusy(busyKey);
    try {
      const definition = scope === 'petty' ? await getPettyReportDefinition(section) : getBigCashReportDefinition(section);
      const { headers, rows } = buildReportMatrix(definition);
      // Esta ventana se abre vacía y luego se rellena desde la aplicación.
      // En Chrome, usar `noopener` en window.open() puede hacer que la llamada
      // devuelva null aunque la pestaña sí se haya abierto; eso provocaba el
      // falso mensaje de "ventana bloqueada" y dejaba about:blank.
      const popup = window.open('', '_blank', 'width=1280,height=860');
      if (!popup) throw new Error('El navegador bloqueó la ventana del reporte.');
      try {
        popup.opener = null;
      } catch {
        // Algunos navegadores no permiten modificar opener; no impide generar el reporte.
      }
      if (scope === 'big' && section === 'daily') {
        popup.document.write(buildDailyCashReportHtml(definition, formatBs));
        popup.document.close();
        popup.focus();
        return;
      }
      const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
      const moneyIndexes = headers.map((label, index) => /monto|saldo|total|pagado|ingreso|egreso|costo|garant/i.test(label) ? index : -1).filter((index) => index >= 0);
      const tableRows = rows.map((values) => `<tr>${values.map((value, index) => `<td class="${moneyIndexes.includes(index) && typeof value === 'number' ? 'money' : ''}">${moneyIndexes.includes(index) && typeof value === 'number' ? esc(formatBs(value)) : esc(value)}</td>`).join('')}</tr>`).join('');
      popup.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(definition.title)}</title><style>@page{size:A4 ${headers.length > 7 ? 'landscape' : 'portrait'};margin:10mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#172033;margin:0;font-size:9px;-webkit-print-color-adjust:exact;print-color-adjust:exact}header{display:flex;justify-content:space-between;gap:20px;border-bottom:3px solid #173a70;padding-bottom:10px;margin-bottom:12px}.brand{font-weight:900;color:#173a70;letter-spacing:.08em}.brand h1{margin:4px 0;font-size:22px}.meta{text-align:right;min-width:220px}.meta strong{display:block;font-size:12px}.summary{display:flex;gap:10px;margin:10px 0 14px}.summary div{border:1px solid #d9e1ec;border-top:3px solid #e84a00;border-radius:7px;padding:8px 12px;min-width:150px}.summary small{display:block;color:#667085}.summary strong{font-size:16px}table{width:100%;border-collapse:collapse;table-layout:auto}th{background:#173a70;color:white;text-transform:uppercase;font-size:7px;padding:7px;text-align:left}td{padding:7px;border:1px solid #dbe2ea;vertical-align:top}tbody tr:nth-child(even){background:#f7f9fc}.money{text-align:right;font-weight:800;white-space:nowrap}.no-print{text-align:right;margin-top:12px}.no-print button{border:0;border-radius:8px;background:#e84a00;color:#fff;padding:9px 14px;font-weight:800}@media print{.no-print{display:none}}</style></head><body><header><div class="brand">EL COPETÍN<h1>${esc(definition.title)}</h1><div>${esc(definition.subtitle)}</div></div><div class="meta"><strong>${esc(getReportRangeLabel(definition.range))}</strong><span>Generado: ${esc(formatDateTime(new Date().toISOString()))}</span></div></header><section class="summary"><div><small>Registros incluidos</small><strong>${rows.length}</strong></div><div><small>Rango</small><strong>${esc(getReportRangeLabel(definition.range))}</strong></div></section><table><thead><tr>${headers.map((header) => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>${tableRows || `<tr><td colspan="${headers.length}">Sin resultados para el rango seleccionado.</td></tr>`}</tbody></table><div class="no-print"><button onclick="window.print()">Imprimir / guardar PDF</button></div></body></html>`);
      popup.document.close();
      popup.focus();
    } catch (error) {
      setCashActionError(error?.message || 'No se pudo generar el PDF.');
    } finally {
      setAccountingSectionReportBusy('');
    }
  };

  const renderAccountingReportActions = (scope, section, { compact = false } = {}) => (
    <div className={`accounting-report-actions ${compact ? 'compact' : ''}`}>
      <button type="button" className="accounting-report-button pdf" onClick={() => void printAccountingSectionPdf(scope, section)} disabled={Boolean(accountingSectionReportBusy) || (scope === 'big' && section === 'daily' && (serverDailyLoading || Boolean(serverDailyError)))}>
        {accountingSectionReportBusy === `${scope}-${section}-pdf` ? 'Generando PDF...' : 'Reporte PDF'}
      </button>
      <button type="button" className="accounting-report-button excel" onClick={() => void exportAccountingSectionExcel(scope, section)} disabled={Boolean(accountingSectionReportBusy) || (scope === 'big' && section === 'daily' && (serverDailyLoading || Boolean(serverDailyError)))}>
        {accountingSectionReportBusy === `${scope}-${section}-excel` ? 'Generando Excel...' : 'Exportar Excel'}
      </button>
    </div>
  );

  const renderPettyReportBar = (section) => {
    const range = pettyWorkspaceRanges[section] ?? { dateFrom: '', dateTo: '' };
    return (
      <div className="accounting-section-reportbar petty-reportbar">
        <div className="accounting-report-range">
          <span>Rango del reporte</span>
          <label><small>Desde</small><input type="date" value={range.dateFrom} onChange={(event) => updatePettyWorkspaceRange(section, 'dateFrom', event.target.value)} /></label>
          <label><small>Hasta</small><input type="date" value={range.dateTo} onChange={(event) => updatePettyWorkspaceRange(section, 'dateTo', event.target.value)} /></label>
          {(range.dateFrom || range.dateTo) ? <button type="button" className="accounting-report-clear" onClick={() => clearPettyWorkspaceRange(section)}>Todo el período</button> : null}
        </div>
        {renderAccountingReportActions('petty', section)}
      </div>
    );
  };

  const updateBigCashWorkspaceRange = (rangeKey, field, value) => {
    if (rangeKey === 'movements') setBigCashPeriod('custom');
    setBigCashWorkspaceRanges((current) => ({
      ...current,
      [rangeKey]: { ...current[rangeKey], [field]: value },
    }));
  };

  const clearBigCashWorkspaceRange = (rangeKey) => {
    if (rangeKey === 'movements') setBigCashPeriod('custom');
    setBigCashWorkspaceRanges((current) => ({
      ...current,
      [rangeKey]: { dateFrom: '', dateTo: '' },
    }));
  };

  const renderBigCashWorkspaceSearch = (placeholder, rangeKey, dateCaption, resultCount = null, resultLabel = 'resultados') => {
    const range = bigCashWorkspaceRanges[rangeKey] ?? { dateFrom: '', dateTo: '' };
    return (
      <div className="bigcash-workspace-filters">
        <div className="bigcash-workspace-search">
          <MiniIcon kind="search" />
          <input
            value={bigCashWorkspaceQuery}
            onChange={(event) => setBigCashWorkspaceQuery(event.target.value)}
            placeholder={placeholder}
          />
          {bigCashWorkspaceQuery ? (
            <button type="button" onClick={() => setBigCashWorkspaceQuery('')} aria-label="Limpiar búsqueda">×</button>
          ) : null}
        </div>
        <div className="bigcash-range-filter">
          <span>{dateCaption}</span>
          <label><small>Desde</small><input type="date" value={range.dateFrom} onChange={(event) => updateBigCashWorkspaceRange(rangeKey, 'dateFrom', event.target.value)} /></label>
          <label><small>Hasta</small><input type="date" value={range.dateTo} onChange={(event) => updateBigCashWorkspaceRange(rangeKey, 'dateTo', event.target.value)} /></label>
          {resultCount !== null ? (
            <span className="bigcash-filter-result-count">
              <strong>{resultCount}</strong>{resultLabel ? ` ${resultCount === 1 && resultLabel === 'contratos encontrados' ? 'contrato encontrado' : resultLabel}` : ''}
            </span>
          ) : null}
          {(range.dateFrom || range.dateTo) ? <button type="button" onClick={() => clearBigCashWorkspaceRange(rangeKey)}>Limpiar fechas</button> : null}
          {renderAccountingReportActions('big', rangeKey, { compact: true })}
        </div>
      </div>
    );
  };

  const renderBigCashRangeOnly = (rangeKey, dateCaption) => {
    const range = bigCashWorkspaceRanges[rangeKey] ?? { dateFrom: '', dateTo: '' };
    return (
      <div className="bigcash-range-filter standalone">
        <span>{dateCaption}</span>
        <label><small>Desde</small><input type="date" value={range.dateFrom} onChange={(event) => updateBigCashWorkspaceRange(rangeKey, 'dateFrom', event.target.value)} /></label>
        <label><small>Hasta</small><input type="date" value={range.dateTo} onChange={(event) => updateBigCashWorkspaceRange(rangeKey, 'dateTo', event.target.value)} /></label>
        {(range.dateFrom || range.dateTo) ? <button type="button" onClick={() => clearBigCashWorkspaceRange(rangeKey)}>Limpiar fechas</button> : null}
        {renderAccountingReportActions('big', rangeKey, { compact: true })}
      </div>
    );
  };

  const renderFundHistoryModal = () => (
    fundHistoryOpen ? (
          <div className="bigcash-report-backdrop fund-history-backdrop" onClick={() => setFundHistoryOpen(false)}>
            <section className="fund-history-modal" role="dialog" aria-modal="true" aria-label="Histórico de fondos" onClick={(event) => event.stopPropagation()}>
              <header className="fund-history-head">
                <div>
                  <span>{isPettyView ? pettyLabel.toUpperCase() : 'CAJA GRANDE'} · DOCUMENTOS DE FONDO</span>
                  <h2>Histórico de fondos</h2>
                  <p>Consulta los ingresos y entregas registrados y vuelve a abrir el mismo documento emitido para cada movimiento.</p>
                </div>
                <button type="button" className="bigcash-report-close" onClick={() => setFundHistoryOpen(false)} aria-label="Cerrar histórico">×</button>
              </header>

              <section className="fund-history-summary" aria-label="Resumen del histórico">
                <article><small>Documentos</small><strong>{fundHistoryRows.length}</strong></article>
                <article className="income"><small>Ingresos de fondos</small><strong>{fundHistoryRows.filter((movement) => movement.fundHistoryKind === 'in').length}</strong></article>
                <article className="delivery"><small>Rendiciones de fondos</small><strong>{fundHistoryRows.filter((movement) => movement.fundHistoryKind === 'out').length}</strong></article>
              </section>

              <nav className="fund-history-tabs" aria-label="Tipo de documento">
                <button type="button" className={fundHistoryView === 'all' ? 'active' : ''} onClick={() => setFundHistoryView('all')}>Todos</button>
                <button type="button" className={fundHistoryView === 'in' ? 'active' : ''} onClick={() => setFundHistoryView('in')}>Ingresos fondos</button>
                <button type="button" className={fundHistoryView === 'out' ? 'active' : ''} onClick={() => setFundHistoryView('out')}>Rendiciones de cuentas</button>
              </nav>

              <div className="fund-history-list">
                {visibleFundHistoryRows.map((movement) => {
                  const isDelivery = movement.fundHistoryKind === 'out';
                  const status = normalizeText(movement?.fundReportStatus || (isDelivery ? 'pending_approval' : 'registered'));
                  const approved = status === 'approved';
                  return <article key={movement.id} className={`fund-history-document ${isDelivery ? 'delivery' : 'income'}`}>
                    <div className="fund-history-document-main">
                      <span className="fund-history-type">{isDelivery ? 'RENDICIÓN DE CUENTAS' : 'INGRESO DE FONDOS'}</span>
                      <strong>{movement.receiptCode || movement.receipt || 'Documento sin número'}</strong>
                      <small>{formatDateTime(movement.createdAt)} · {getPaymentMethodLabel(movement)}</small>
                    </div>
                    <div className="fund-history-document-detail">
                      <span>{isDelivery ? 'Recibido por' : 'Registrado por'}</span>
                      <strong>{isDelivery ? (movement.fundRecipientName || '-') : getMovementUserLabel(movement)}</strong>
                      {isDelivery && movement.fundRecipientDocument ? <small>CI / Doc.: {movement.fundRecipientDocument}</small> : null}
                    </div>
                    <div className="fund-history-document-amount">
                      <span>Monto</span>
                      <strong>{formatBs(Math.abs(toNumber(movement.amountBs)))}</strong>
                      <small className={isDelivery ? (approved ? 'approved' : 'pending') : 'registered'}>{isDelivery ? (approved ? 'APROBADA' : 'PENDIENTE') : 'REGISTRADO'}</small>
                    </div>
                    <button type="button" className="fund-history-open-document" onClick={() => void openFundHistoryDocument(movement)}>{isDelivery ? 'Ver documento' : 'Ver recibo'}</button>
                  </article>;
                })}
                {!visibleFundHistoryRows.length ? <p className="status fund-history-empty">No existen documentos de fondos para esta selección.</p> : null}
              </div>
            </section>
          </div>
        ) : null
  );

  const renderFundActionModal = () => (
    fundModal ? (
          <div className="bigcash-report-backdrop fund-action-backdrop" onClick={() => !fundSubmitting && setFundModal(null)}>
            <section className="fund-action-modal" role="dialog" aria-modal="true" aria-label={fundModal === 'in' ? 'Ingreso de fondos' : 'Egreso de fondos'} onClick={(event) => event.stopPropagation()}>
              <header className="fund-action-modal-head">
                <div>
                  <span>{fundBoxLabel.toUpperCase()} · FONDO OPERATIVO</span>
                  <h2>{fundModal === 'in' ? 'Ingreso de fondos' : 'Entrega de fondos'}</h2>
                  <p>{fundModal === 'in'
                    ? (fundBoxType === 'PETTY_CASH' ? `Registra un ingreso propio de ${pettyLabel}.` : 'Registra dinero que ingresa al fondo y conserva su medio de pago.')
                    : 'Registra la salida real del fondo. Se generará un reporte para firma y aprobación.'}</p>
                </div>
                <button type="button" className="bigcash-report-close" onClick={() => setFundModal(null)} disabled={fundSubmitting}>×</button>
              </header>

              <div className="fund-current-summary">
                <article><small>Fondo total</small><strong>{formatBs(selectedFundSummary.totalBs)}</strong></article>
                {!isPettyView || !isDigitalPetty ? <article><small>Efectivo</small><strong>{formatBs(selectedFundSummary.cashBs)}</strong></article> : null}
                {!isPettyView || isDigitalPetty ? <article><small>Digital</small><strong>{formatBs(selectedFundSummary.digitalBs)}</strong></article> : null}
              </div>

              <form className="fund-action-form" onSubmit={handleSubmitFundAction}>
                <label>
                  <span>Monto (Bs)</span>
                  <input type="number" min={fundModal === 'in' && isDigitalPetty ? '0' : '0.01'} step="0.01" value={fundForm.amountBs} onChange={(event) => setFundForm((current) => ({ ...current, amountBs: event.target.value }))} required />
                  {fundModal === 'in' && isDigitalPetty ? <small>Bs 0 registra una apertura sin modificar el saldo actual.</small> : null}
                </label>
                <label>
                  <span>Fecha y hora</span>
                  <input type="datetime-local" value={fundForm.createdAt} onChange={(event) => setFundForm((current) => ({ ...current, createdAt: event.target.value }))} required />
                </label>
                <label>
                  <span>Medio</span>
                  <select disabled={fundBoxType === 'PETTY_CASH'} value={fundForm.paymentMethod} onChange={(event) => setFundForm((current) => ({ ...current, paymentMethod: event.target.value, paymentAccount: event.target.value === 'qr' ? current.paymentAccount : '' }))}>
                    {fundBoxType === 'PETTY_CASH' ? <option value={pettyMethod}>{isDigitalPetty ? 'QR / digital' : 'Efectivo'}</option> : <><option value="efectivo">Efectivo</option><option value="qr">QR / digital</option></>}
                  </select>
                </label>
                {fundForm.paymentMethod === 'qr' ? <label>
                  <span>Cuenta digital</span>
                  <select value={fundForm.paymentAccount} onChange={(event) => setFundForm((current) => ({ ...current, paymentAccount: event.target.value }))} required>
                    <option value="">Seleccionar cuenta</option>
                    {(isPettyView ? PETTY_DIGITAL_ACCOUNTS : QR_ACCOUNT_OPTIONS).map((account) => <option key={account} value={account}>{account}</option>)}
                  </select>
                </label> : null}
                <label className="fund-form-wide">
                  <span>Concepto</span>
                  <input value={fundForm.description} onChange={(event) => setFundForm((current) => ({ ...current, description: event.target.value }))} required />
                </label>
                {fundModal === 'out' ? <>
                  <label>
                    <span>Recibido por</span>
                    <input value={fundForm.recipientName} onChange={(event) => setFundForm((current) => ({ ...current, recipientName: event.target.value }))} placeholder="Nombre completo" required />
                  </label>
                  <label>
                    <span>CI / documento</span>
                    <input value={fundForm.recipientDocument} onChange={(event) => setFundForm((current) => ({ ...current, recipientDocument: event.target.value }))} placeholder="Opcional" />
                  </label>
                </> : null}
                <label className="fund-form-wide">
                  <span>Observación</span>
                  <textarea rows={3} value={fundForm.notes} onChange={(event) => setFundForm((current) => ({ ...current, notes: event.target.value }))} placeholder="Detalle adicional del movimiento" />
                </label>
                {fundActionError ? <p className="fund-action-error">{fundActionError}</p> : null}
                <footer className="fund-action-form-actions">
                  <button type="button" className="ghost-button" onClick={() => setFundModal(null)} disabled={fundSubmitting}>Cancelar</button>
                  <button type="submit" className={`fund-submit-button ${fundModal === 'in' ? 'income' : 'delivery'}`} disabled={fundSubmitting}>{fundSubmitting ? 'Registrando...' : fundModal === 'in' ? 'Registrar ingreso' : 'Registrar entrega y generar reporte'}</button>
                </footer>
              </form>

              {fundModal === 'out' && modalPendingFundDeliveries.length > 0 ? <section className="fund-pending-deliveries">
                <header><div><span>CONTROL</span><h3>Entregas pendientes de aprobación</h3></div><b>{modalPendingFundDeliveries.length}</b></header>
                <div>
                  {modalPendingFundDeliveries.slice(0, 6).map((movement) => <article key={movement.id}>
                    <span><strong>{movement.receiptCode || movement.receipt || 'Entrega'}</strong><small>{formatDateTime(movement.createdAt)} · {getPaymentMethodLabel(movement)}</small></span>
                    <b>{formatBs(Math.abs(toNumber(movement.amountBs)))}</b>
                    <button type="button" onClick={() => printFundDeliveryReport(movement)}>Imprimir</button>
                    <button type="button" className="approve" onClick={() => void handleApproveFundDelivery(movement)} disabled={fundApprovalBusyId === String(movement.id)}>{fundApprovalBusyId === String(movement.id) ? 'Aprobando...' : 'Aprobar'}</button>
                  </article>)}
                </div>
              </section> : null}
            </section>
          </div>
        ) : null
  );

  if (activeModule === 'contabilidad_caja_grande') {
    return (
      <section className="panel accounting-bigcash-view accounting-redesign bigcash-balanced-layout">
        <style>{`
          .bigcash-balanced-layout {
            --bigcash-gap: 14px;
            --bigcash-border: #dde5ef;
            --bigcash-muted: #667085;
            --bigcash-ink: #102a56;
            --bigcash-surface: #ffffff;
          }

          .bigcash-receivables-header-actions {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
            justify-content: flex-end;
          }
          .bigcash-generate-report-button {
            min-height: 42px;
            padding-inline: 18px;
            white-space: nowrap;
          }
          .bigcash-filter-result-count {
            min-height: 38px;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 0 12px;
            border: 1px solid #cfe8d7;
            border-radius: 10px;
            background: #eefbf2;
            color: #287542;
            font-size: 12px;
            font-weight: 700;
            white-space: nowrap;
          }
          .bigcash-filter-result-count strong {
            font-size: 17px;
            line-height: 1;
          }
          .bigcash-report-backdrop {
            position: fixed;
            inset: 0;
            z-index: 9999;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
            background: rgba(15, 23, 42, .62);
          }
          .bigcash-report-modal {
            width: min(1240px, 96vw);
            max-height: 92vh;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            border-radius: 18px;
            background: #fff;
            box-shadow: 0 24px 70px rgba(15, 23, 42, .28);
          }
          .bigcash-report-modal-head {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 16px;
            padding: 18px 20px 14px;
            border-bottom: 1px solid #e2e8f0;
          }
          .bigcash-report-modal-head h2 { margin: 0; font-size: 24px; color: #111827; }
          .bigcash-report-modal-head p { margin: 4px 0 0; color: #64748b; }
          .bigcash-report-close {
            width: 34px; height: 34px; border: 1px solid #dbe3ee; border-radius: 9px; background: #fff; color: #64748b; font-size: 20px; cursor: pointer;
          }
          .bigcash-report-document {
            flex: 1;
            overflow: auto;
            padding: 18px 20px 24px;
            background: #f4f7fb;
          }
          .bigcash-report-page {
            max-width: 1120px;
            margin: 0 auto;
            padding: 20px;
            background: #fff;
            border: 1px solid #dbe3ee;
            box-shadow: 0 3px 12px rgba(15,23,42,.06);
          }
          .bigcash-report-doc-head { display: grid; grid-template-columns: minmax(0,1fr) 270px; gap: 22px; align-items: end; padding-bottom: 12px; border-bottom: 3px solid #173a70; }
          .bigcash-report-brand { color: #173a70; font-size: 10px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; }
          .bigcash-report-doc-head h3 { margin: 5px 0 4px; font-size: 27px; color: #111827; }
          .bigcash-report-doc-head p { margin: 0; color: #64748b; }
          .bigcash-report-meta { border-left: 1px solid #cbd5e1; padding-left: 15px; }
          .bigcash-report-meta div { display: flex; justify-content: space-between; gap: 10px; margin: 4px 0; font-size: 11px; }
          .bigcash-report-meta span { color: #64748b; font-weight: 700; text-transform: uppercase; }
          .bigcash-report-summary { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 9px; margin: 15px 0; }
          .bigcash-report-summary article { border: 1px solid #d7dee8; border-top: 3px solid #173a70; padding: 10px 12px; }
          .bigcash-report-summary article.money { border-top-color: #16803c; }
          .bigcash-report-summary small { display:block; color:#64748b; font-size:10px; font-weight:800; text-transform:uppercase; }
          .bigcash-report-summary strong { display:block; margin-top:5px; color:#173a70; font-size:21px; }
          .bigcash-report-summary article.money strong { color:#16803c; }
          .bigcash-report-section { margin-top: 17px; }
          .bigcash-report-section h4 { margin:0 0 7px; padding-bottom:5px; border-bottom:1px solid #cbd5e1; color:#172033; font-size:14px; }
          .bigcash-report-table { width:100%; border-collapse:collapse; font-size:11px; }
          .bigcash-report-table th { padding:7px 6px; background:#173a70; color:#fff; font-size:9px; text-transform:uppercase; text-align:left; }
          .bigcash-report-table td { padding:7px 6px; border:1px solid #dbe2ea; vertical-align:top; }
          .bigcash-report-table tbody tr:nth-child(even) { background:#f8fafc; }
          .bigcash-report-table .amount { text-align:right; font-weight:800; white-space:nowrap; }
          .bigcash-report-table small { display:block; margin-top:2px; color:#64748b; }
          .bigcash-report-footer { display:flex; justify-content:flex-end; gap:9px; padding:13px 18px; border-top:1px solid #e2e8f0; background:#fff; }
          @media (max-width: 900px) {
            .bigcash-report-doc-head { grid-template-columns: 1fr; }
            .bigcash-report-meta { border-left: 0; border-top: 1px solid #cbd5e1; padding: 10px 0 0; }
            .bigcash-report-summary { grid-template-columns: 1fr; }
          }
          .bigcash-balanced-layout .accounting-bigcash-head {
            min-height: auto;
            padding: 22px 24px;
            border-radius: 18px;
            align-items: center;
          }

          .bigcash-balanced-layout .accounting-bigcash-head h2 {
            margin: 0;
            font-size: clamp(30px, 2.4vw, 42px);
            line-height: 1;
            letter-spacing: -1.2px;
          }

          .bigcash-balanced-layout .accounting-bigcash-head p {
            margin: 7px 0 10px;
            font-size: 14px;
          }

          .bigcash-balanced-layout .accounting-overview-actions {
            align-items: center;
            gap: 10px;
          }

          .bigcash-balanced-layout .accounting-date-control,
          .bigcash-balanced-layout .accounting-bigcash-action-group button {
            min-height: 42px;
          }

          .bigcash-balanced-layout .accounting-core-kpis {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: var(--bigcash-gap);
            margin-top: 16px;
          }

          .bigcash-balanced-layout .bigcash-kpi-card {
            position: relative;
            min-width: 0;
            min-height: 116px;
            padding: 17px 18px;
            border: 1px solid var(--bigcash-border);
            border-radius: 16px;
            overflow: hidden;
            text-align: left;
          }

          .bigcash-balanced-layout .bigcash-kpi-content {
            display: grid;
            grid-template-columns: 36px minmax(0, 1fr);
            gap: 12px;
            align-items: start;
          }

          .bigcash-balanced-layout .bigcash-hero-icon {
            width: 36px;
            height: 36px;
            min-width: 36px;
            border-radius: 11px;
          }

          .bigcash-balanced-layout .bigcash-kpi-card strong {
            display: block;
            min-height: 28px;
            font-size: 11px;
            line-height: 1.25;
            letter-spacing: .25px;
          }

          .bigcash-balanced-layout .bigcash-kpi-card h3 {
            margin: 4px 0 4px;
            font-size: clamp(22px, 1.55vw, 29px);
            line-height: 1.05;
            letter-spacing: -.55px;
            white-space: nowrap;
          }

          .bigcash-balanced-layout .bigcash-kpi-card p {
            margin: 0;
            color: var(--bigcash-muted);
            font-size: 11.5px;
            line-height: 1.3;
          }

          .bigcash-balanced-layout .bigcash-kpi-card .pill {
            top: 9px;
            right: 10px;
            font-size: 9px;
          }

          .bigcash-balanced-layout .bigcash-ledger-overview {
            display: grid;
            grid-template-columns: minmax(360px, .92fr) minmax(0, 1.48fr);
            gap: var(--bigcash-gap);
            align-items: stretch;
            margin-top: 14px;
          }

          .bigcash-balanced-layout .bigcash-ledger-card {
            min-width: 0;
            min-height: 218px;
            padding: 18px;
            border: 1px solid var(--bigcash-border);
            border-radius: 16px;
            background: var(--bigcash-surface);
          }

          .bigcash-balanced-layout .bigcash-ledger-card.closing {
            display: grid;
            grid-template-rows: auto auto 1fr;
            gap: 14px;
            border-left: 4px solid #194b91;
          }

          .bigcash-balanced-layout .bigcash-ledger-card.closing > div:first-child {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
          }

          .bigcash-balanced-layout .bigcash-ledger-card.closing > div:first-child span,
          .bigcash-balanced-layout .bigcash-ledger-card.methods header span {
            color: var(--bigcash-muted);
            font-size: 11px;
            font-weight: 700;
          }

          .bigcash-balanced-layout .bigcash-ledger-card h3 {
            margin: 3px 0 0;
            color: var(--bigcash-ink);
            font-size: 18px;
            line-height: 1.2;
          }

          .bigcash-balanced-layout .bigcash-ledger-totals {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 9px;
          }

          .bigcash-balanced-layout .bigcash-ledger-totals > span,
          .bigcash-balanced-layout .bigcash-ledger-split > span {
            min-width: 0;
            padding: 11px 12px;
            border: 1px solid #e3eaf3;
            border-radius: 11px;
            background: #f8fafc;
          }

          .bigcash-balanced-layout .bigcash-ledger-totals small,
          .bigcash-balanced-layout .bigcash-ledger-split span {
            font-size: 10.5px;
          }

          .bigcash-balanced-layout .bigcash-ledger-totals strong {
            display: block;
            margin-top: 4px;
            font-size: 15px;
            white-space: nowrap;
          }

          .bigcash-balanced-layout .bigcash-ledger-split {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 9px;
            align-self: end;
          }

          .bigcash-balanced-layout .bigcash-ledger-split > span {
            display: flex;
            justify-content: space-between;
            gap: 10px;
          }

          .bigcash-balanced-layout .bigcash-ledger-card.methods {
            display: flex;
            flex-direction: column;
          }

          .bigcash-balanced-layout .bigcash-ledger-card.methods header {
            margin-bottom: 12px;
          }

          .bigcash-balanced-layout .bigcash-payment-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 9px;
            align-content: start;
          }

          .bigcash-balanced-layout .bigcash-payment-card {
            display: grid;
            grid-template-columns: 28px minmax(0, 1fr);
            grid-template-areas:
              "badge detail"
              "net net"
              "flow flow";
            gap: 4px 8px;
            min-width: 0;
            min-height: 88px;
            padding: 10px 11px;
            border-radius: 12px;
          }

          .bigcash-balanced-layout .bigcash-payment-card > span {
            grid-area: badge;
            width: 28px;
            height: 28px;
            min-width: 28px;
            font-size: 9px;
          }

          .bigcash-balanced-layout .bigcash-payment-card > div {
            grid-area: detail;
            min-width: 0;
          }

          .bigcash-balanced-layout .bigcash-payment-card strong {
            display: block;
            font-size: 11px;
            line-height: 1.15;
          }

          .bigcash-balanced-layout .bigcash-payment-card small {
            display: block;
            margin-top: 2px;
            overflow: hidden;
            color: var(--bigcash-muted);
            font-size: 9.5px;
            line-height: 1.2;
            text-overflow: ellipsis;
            white-space: nowrap;
          }

          .bigcash-balanced-layout .bigcash-payment-card > b {
            grid-area: net;
            margin-top: 2px;
            font-size: 12px;
            line-height: 1.15;
          }

          .bigcash-balanced-layout .bigcash-payment-card > em {
            grid-area: flow;
            font-size: 9.5px;
            line-height: 1.2;
          }

          @media (max-width: 1280px) {
            .bigcash-balanced-layout .accounting-core-kpis {
              grid-template-columns: repeat(2, minmax(0, 1fr));
            }

            .bigcash-balanced-layout .bigcash-ledger-overview {
              grid-template-columns: 1fr;
            }

            .bigcash-balanced-layout .bigcash-payment-grid {
              grid-template-columns: repeat(3, minmax(0, 1fr));
            }
          }

          @media (max-width: 760px) {
            .bigcash-receivables-header-actions {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
            justify-content: flex-end;
          }
          .bigcash-generate-report-button {
            min-height: 42px;
            padding-inline: 18px;
            white-space: nowrap;
          }
          .bigcash-filter-result-count {
            min-height: 38px;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 0 12px;
            border: 1px solid #cfe8d7;
            border-radius: 10px;
            background: #eefbf2;
            color: #287542;
            font-size: 12px;
            font-weight: 700;
            white-space: nowrap;
          }
          .bigcash-filter-result-count strong {
            font-size: 17px;
            line-height: 1;
          }
          .bigcash-report-backdrop {
            position: fixed;
            inset: 0;
            z-index: 9999;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px;
            background: rgba(15, 23, 42, .62);
          }
          .bigcash-report-modal {
            width: min(1240px, 96vw);
            max-height: 92vh;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            border-radius: 18px;
            background: #fff;
            box-shadow: 0 24px 70px rgba(15, 23, 42, .28);
          }
          .bigcash-report-modal-head {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 16px;
            padding: 18px 20px 14px;
            border-bottom: 1px solid #e2e8f0;
          }
          .bigcash-report-modal-head h2 { margin: 0; font-size: 24px; color: #111827; }
          .bigcash-report-modal-head p { margin: 4px 0 0; color: #64748b; }
          .bigcash-report-close {
            width: 34px; height: 34px; border: 1px solid #dbe3ee; border-radius: 9px; background: #fff; color: #64748b; font-size: 20px; cursor: pointer;
          }
          .bigcash-report-document {
            flex: 1;
            overflow: auto;
            padding: 18px 20px 24px;
            background: #f4f7fb;
          }
          .bigcash-report-page {
            max-width: 1120px;
            margin: 0 auto;
            padding: 20px;
            background: #fff;
            border: 1px solid #dbe3ee;
            box-shadow: 0 3px 12px rgba(15,23,42,.06);
          }
          .bigcash-report-doc-head { display: grid; grid-template-columns: minmax(0,1fr) 270px; gap: 22px; align-items: end; padding-bottom: 12px; border-bottom: 3px solid #173a70; }
          .bigcash-report-brand { color: #173a70; font-size: 10px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; }
          .bigcash-report-doc-head h3 { margin: 5px 0 4px; font-size: 27px; color: #111827; }
          .bigcash-report-doc-head p { margin: 0; color: #64748b; }
          .bigcash-report-meta { border-left: 1px solid #cbd5e1; padding-left: 15px; }
          .bigcash-report-meta div { display: flex; justify-content: space-between; gap: 10px; margin: 4px 0; font-size: 11px; }
          .bigcash-report-meta span { color: #64748b; font-weight: 700; text-transform: uppercase; }
          .bigcash-report-summary { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 9px; margin: 15px 0; }
          .bigcash-report-summary article { border: 1px solid #d7dee8; border-top: 3px solid #173a70; padding: 10px 12px; }
          .bigcash-report-summary article.money { border-top-color: #16803c; }
          .bigcash-report-summary small { display:block; color:#64748b; font-size:10px; font-weight:800; text-transform:uppercase; }
          .bigcash-report-summary strong { display:block; margin-top:5px; color:#173a70; font-size:21px; }
          .bigcash-report-summary article.money strong { color:#16803c; }
          .bigcash-report-section { margin-top: 17px; }
          .bigcash-report-section h4 { margin:0 0 7px; padding-bottom:5px; border-bottom:1px solid #cbd5e1; color:#172033; font-size:14px; }
          .bigcash-report-table { width:100%; border-collapse:collapse; font-size:11px; }
          .bigcash-report-table th { padding:7px 6px; background:#173a70; color:#fff; font-size:9px; text-transform:uppercase; text-align:left; }
          .bigcash-report-table td { padding:7px 6px; border:1px solid #dbe2ea; vertical-align:top; }
          .bigcash-report-table tbody tr:nth-child(even) { background:#f8fafc; }
          .bigcash-report-table .amount { text-align:right; font-weight:800; white-space:nowrap; }
          .bigcash-report-table small { display:block; margin-top:2px; color:#64748b; }
          .bigcash-report-footer { display:flex; justify-content:flex-end; gap:9px; padding:13px 18px; border-top:1px solid #e2e8f0; background:#fff; }
          @media (max-width: 900px) {
            .bigcash-report-doc-head { grid-template-columns: 1fr; }
            .bigcash-report-meta { border-left: 0; border-top: 1px solid #cbd5e1; padding: 10px 0 0; }
            .bigcash-report-summary { grid-template-columns: 1fr; }
          }
          .bigcash-balanced-layout .accounting-bigcash-head {
              padding: 18px;
            }

            .bigcash-balanced-layout .accounting-core-kpis,
            .bigcash-balanced-layout .bigcash-payment-grid,
            .bigcash-balanced-layout .bigcash-ledger-totals,
            .bigcash-balanced-layout .bigcash-ledger-split {
              grid-template-columns: 1fr;
            }

            .bigcash-balanced-layout .bigcash-kpi-card h3 {
              white-space: normal;
            }
          }
        `}</style>
        <header className="accounting-bigcash-head">
          <div>
            <span className="accounting-head-eyebrow">CONTROL FINANCIERO CENTRAL</span>
            <h2>Caja Grande</h2>
            <p>Dinero recibido, custodiado y egresado desde contratos y operaciones.</p>
            <span className="accounting-source-badge"><i />Sincronizado con Órdenes y recibos</span>
          </div>
          <div className="accounting-overview-actions">
            <label className="accounting-date-control">
              <input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
              <span className="date-icon"><MiniIcon kind="calendar" /></span>
            </label>
            <div className="accounting-bigcash-action-group" aria-label="Movimientos de Caja Grande">
              <button type="button" className="accounting-overview-primary" onClick={() => openCashAction('income', { category: 'ingreso_manual' })}>
                <span>+ Ingreso</span>
              </button>
              <button
                type="button"
                className="accounting-overview-secondary danger"
                onClick={() => openFundAction('out')}
              >
                <MiniIcon kind="down" />
                <span>Egreso de fondos</span>
              </button>
            </div>
          </div>
        </header>

        <section className="bigcash-kpi-grid accounting-core-kpis">
          <button type="button" className="bigcash-kpi-card balance is-clickable" onClick={() => setBigCashWorkspaceTab('movements')}>
            <small className="pill">Disponible</small>
            <div className="bigcash-kpi-content">
              <span className="bigcash-hero-icon blue"><CashIcon kind="petty" /></span>
              <div>
                <strong>DINERO OPERATIVO DISPONIBLE</strong>
                <h3 className="value-blue">{formatBs(operationalBigCashBs)}</h3>
                <p>Dinero propio que puede utilizarse ahora.</p>
              </div>
            </div>
          </button>
          <button type="button" className="bigcash-kpi-card guarantee is-clickable" onClick={() => setBigCashWorkspaceTab('guarantees')}>
            <small className="pill warning">No disponible</small>
            <div className="bigcash-kpi-content">
              <span className="bigcash-hero-icon violet"><MiniIcon kind="lock" /></span>
              <div>
                <strong>DINERO DE CLIENTES EN CUSTODIA</strong>
                <h3 className="value-violet">{formatBs(guaranteesHeldBs)}</h3>
                <p>No es ingreso ni dinero disponible de la empresa.</p>
              </div>
            </div>
            <small className="bigcash-kpi-footnote">Por validar: {formatBs(unvalidatedGuaranteesBs)}</small>
          </button>
          <button type="button" className="bigcash-kpi-card income is-clickable" onClick={() => setBigCashWorkspaceTab('receivables')}>
            <div className="bigcash-kpi-content">
              <span className="bigcash-hero-icon orange"><MiniIcon kind="info" /></span>
              <div>
                <strong>DINERO PENDIENTE DE COBRO</strong>
                <h3 className="value-orange">{formatBs(pendingReceivableBs)}</h3>
                <p>Todavía no forma parte del dinero en caja.</p>
              </div>
            </div>
            <small className="bigcash-kpi-footnote">{pendingReceivableRows.length} contrato{pendingReceivableRows.length === 1 ? '' : 's'} con saldo</small>
          </button>
        </section>

        <section className="bigcash-reconciliation" aria-label="Composición del dinero físico">
          <div>
            <span>TOTAL FÍSICO EN CAJA GRANDE</span>
            <strong>{formatBs(bigCashBalanceBs)}</strong>
            <small>Dinero contado entre caja y cuentas receptoras</small>
          </div>
          <div className="bigcash-reconciliation-formula">
            <span><small>Disponible para operar</small><b>{formatBs(operationalBigCashBs)}</b></span>
            <i>+</i>
            <span><small>Garantías pagadas en custodia</small><b>{formatBs(guaranteesHeldBs)}</b></span>
            <i>=</i>
            <span className="total"><small>Total físico</small><b>{formatBs(bigCashBalanceBs)}</b></span>
          </div>
        </section>

        <nav className="bigcash-workspace-tabs" aria-label="Áreas de Caja Grande" style={{ display: 'flex', flexWrap: 'nowrap', overflowX: 'auto', gap: 12, scrollbarWidth: 'thin' }}>
          {[
            ['summary', 'Resumen', null],
            ['accounts', 'Cuentas', accountLedgerData.accounts.length || null],
            ['receipts', 'Comprobantes', receiptBrowserData.total || null],
            ['receivables', 'Cobros', pendingReceivableRows.length],
            ['guarantees', 'Garantías', needsGuaranteeDetail ? guaranteesToReturnRows.length : (lightweightGuaranteeMetrics?.pendingCount ?? 0)],
            ['issues', 'Daños y faltantes', needsIssueDetail ? returnIssueRows.length : (Array.isArray(cashReturnIssues) ? cashReturnIssues.length : 0)],
            ['prepaid', 'Prepago VIP', prepaidLedgerRows.length],
            ['movements', 'Movimientos', filteredBigCashRows.length],
            ['voided', 'Anulados', voidedBigCashRows.length],
            ['daily', 'Reporte diario', dailyReportRows.length],
          ].map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={bigCashWorkspaceTab === id ? 'active' : ''}
              style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}
              onClick={() => {
                setBigCashWorkspaceTab(id);
                setBigCashWorkspaceQuery('');
              }}
            >
              <span>{label}</span>{count !== null ? <b>{count}</b> : null}
            </button>
          ))}
        </nav>

        <section className="bigcash-workspace-panel bigcash-summary-workspace" hidden={bigCashWorkspaceTab !== 'summary'}>
          {renderBigCashRangeOnly('summary', 'Filtrar resumen por fecha de movimiento')}
          <div className="bigcash-ledger-overview">
          <article className="bigcash-ledger-card closing bigcash-period-strip">
            <div className="bigcash-period-heading">
              <span>MOVIMIENTO DEL PERÍODO</span>
              <h3>{bigCashPeriodRange.dateFrom || bigCashPeriodRange.dateTo
                ? `${bigCashPeriodRange.dateFrom ? formatDate(bigCashPeriodRange.dateFrom) : 'Inicio'} - ${bigCashPeriodRange.dateTo ? formatDate(bigCashPeriodRange.dateTo) : 'Hoy'}`
                : 'Todo el historial'}</h3>
            </div>
            <div className="bigcash-period-equation">
              <span><small>Cobrado</small><strong className="value-green">{formatBs(periodBigCashCollectedBs)}</strong></span>
              <i>−</i>
              <span><small>Egresado</small><strong className="value-orange">{formatBs(periodBigCashOutBs)}</strong></span>
              <i>=</i>
              <span className="net"><small>Resultado neto</small><strong className={periodBigCashNetBs < 0 ? 'value-orange' : 'value-blue'}>{formatBs(periodBigCashNetBs)}</strong></span>
            </div>
            <div className="bigcash-period-allocation">
              <span><small>Aplicado a operación</small><b>{formatBs(periodOperationalIncomeBs)}</b></span>
              <span><small>Apartado en garantías</small><b>{formatBs(periodGuaranteeIncomeBs)}</b></span>
            </div>
          </article>

          <article className="bigcash-ledger-card methods">
            <header>
              <div>
                <span>COBROS DEL MISMO PERÍODO</span>
                <h3>Detalle por medio y cuenta receptora</h3>
              </div>
            </header>
            <div className="bigcash-channel-table-wrap">
              <table className="bigcash-channel-table">
                <thead>
                  <tr>
                    <th>Medio</th>
                    <th>Cuenta receptora</th>
                    <th>Movimientos</th>
                    <th>Ingresó</th>
                    <th>Devuelto</th>
                    <th>Neto</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePaymentChannelRows.map((method) => (
                    <tr key={method.key}>
                      <td><span className={`bigcash-channel-badge ${method.className}`}>{method.shortLabel}</span><strong>{method.label}</strong></td>
                      <td>{method.account || 'Caja física'}</td>
                      <td>{method.count}</td>
                      <td className="income">{formatBs(method.collectedBs)}</td>
                      <td className="out">{formatBs(method.outBs)}</td>
                      <td className={method.netBs < 0 ? 'out net' : 'income net'}>{formatBs(method.netBs)}</td>
                    </tr>
                  ))}
                  {visiblePaymentChannelRows.length === 0 ? <tr><td colSpan={6}><p className="status">Sin movimientos confirmados en este período.</p></td></tr> : null}
                </tbody>
              </table>
            </div>
          </article>
          </div>
          <article className="bigcash-card bigcash-transport-summary">
            <header>
              <div>
                <span>RESULTADO COMPLEMENTARIO</span>
                <h3><span className="bigcash-title-icon orange"><MiniIcon kind="chart" /></span>Transporte del período</h3>
                <p>El transporte se controla por separado del alquiler y de las garantías.</p>
              </div>
            </header>
            <div className="transport-margin-grid">
              <span><small>Cobrado</small><b className="value-green">{formatBs(monthTransportRevenueBs)}</b></span>
              <span><small>Gastado</small><b className="value-orange">{formatBs(monthTransportExpenseBs)}</b></span>
              <span className={monthTransportMarginBs >= 0 ? 'positive' : 'negative'}><small>Resultado</small><b>{formatBs(monthTransportMarginBs)}</b></span>
            </div>
          </article>
        </section>

        <section className="bigcash-workspace-panel" hidden={bigCashWorkspaceTab !== 'accounts'}>
          <article className="bigcash-card bigcash-movements">
            <header>
              <div>
                <span>TRAZABILIDAD POR CUENTA</span>
                <h3><span className="bigcash-title-icon blue"><CashIcon kind="table" /></span>Cuentas receptoras y efectivo</h3>
                <p>Consulta ingresos y egresos confirmados de cada medio sin cargar el estado completo.</p>
              </div>
              <div className="bigcash-header-total">
                <small>Neto del filtro</small>
                <strong>{formatBs(accountLedgerData.summary?.netBs ?? 0)}</strong>
              </div>
            </header>
            {renderBigCashRangeOnly('accounts', 'Fecha del movimiento')}
            <div className="bigcash-toolbar">
              <label>
                <select value={accountLedgerKey} onChange={(event) => setAccountLedgerKey(event.target.value)}>
                  <option value="all">Todas las cuentas</option>
                  {accountLedgerData.accounts.map((account) => (
                    <option key={account.key} value={account.key}>
                      {account.label} · {account.count} mov.
                    </option>
                  ))}
                </select>
              </label>
              <label className="bigcash-search">
                <input
                  value={bigCashWorkspaceQuery}
                  onChange={(event) => setBigCashWorkspaceQuery(event.target.value)}
                  placeholder="Buscar concepto, contrato, cliente, recibo o usuario..."
                />
                <MiniIcon kind="search" />
              </label>
            </div>
            <div className="bigcash-period-equation" style={{ marginBottom: 14 }}>
              <span><small>Ingresos</small><strong className="value-green">{formatBs(accountLedgerData.summary?.incomeBs ?? 0)}</strong></span>
              <i>−</i>
              <span><small>Egresos</small><strong className="value-orange">{formatBs(accountLedgerData.summary?.outBs ?? 0)}</strong></span>
              <i>=</i>
              <span className="net"><small>Neto</small><strong>{formatBs(accountLedgerData.summary?.netBs ?? 0)}</strong></span>
            </div>
            {accountLedgerData.error ? <p className="status">{accountLedgerData.error}</p> : null}
            <div className="bigcash-table-wrap">
              <table className="accounting-table bigcash-table" style={{ tableLayout: 'fixed', width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>Fecha</th>
                    <th style={{ width: 140 }}>Cuenta</th>
                    <th>Movimiento</th>
                    <th style={{ width: 170 }}>Origen / referencia</th>
                    <th style={{ width: 110 }}>Ingreso</th>
                    <th style={{ width: 110 }}>Egreso</th>
                    <th style={{ width: 140 }}>Registrado por</th>
                    <th style={{ width: 110 }}>Recibo</th>
                  </tr>
                </thead>
                <tbody>
                  {accountLedgerData.rows.map((movement) => {
                    const amount = toNumber(movement.amountBs);
                    return (
                      <tr key={movement.id} className={isVoidedCashMovement(movement) ? 'cash-row-voided' : ''}>
                        <td style={{ verticalAlign: 'top' }}><strong style={{ display: 'block' }}>{formatDate(movement.createdAt)}</strong><small style={{ display: 'block' }}>{getHourLabel(movement.createdAt)}</small></td>
                        <td style={{ verticalAlign: 'top' }}><span className={`payment-method-pill ${getPaymentMethodMeta(movement.paymentMethod).className}`} style={{ display: 'inline-flex', maxWidth: '100%', whiteSpace: 'normal', wordBreak: 'break-word' }}>{getPaymentMethodLabel(movement)}</span></td>
                        <td style={{ verticalAlign: 'top' }}><strong style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.25 }}>{movement.description || movement.category || 'Movimiento'}</strong><small style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{movement.category || movement.type || ''}</small></td>
                        <td style={{ verticalAlign: 'top' }}><strong style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{movement.referenceLabel || getMovementReference(movement)}</strong>{movement.customerName ? <small style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{movement.customerName}</small> : null}</td>
                        <td className="amount">{amount > 0 && !isVoidedCashMovement(movement) ? formatBs(amount) : '-'}</td>
                        <td className="negative amount">{amount < 0 && !isVoidedCashMovement(movement) ? formatBs(Math.abs(amount)) : '-'}</td>
                        <td style={{ verticalAlign: 'top' }}><span className="bigcash-user-label" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{movement.userLabel || getMovementUserLabel(movement)}</span></td>
                        <td>{renderReceiptActions(movement)}</td>
                      </tr>
                    );
                  })}
                  {accountLedgerData.rows.length === 0 ? (
                    <tr><td colSpan={8}><p className="status">{accountLedgerData.loading ? 'Cargando movimientos de cuenta...' : 'No hay movimientos para esta cuenta y período.'}</p></td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            {accountLedgerData.total > accountLedgerData.rows.length ? (
              <small className="bigcash-action-muted">Mostrando {accountLedgerData.rows.length} de {accountLedgerData.total} movimientos. Ajusta el rango de fechas para acotar la consulta.</small>
            ) : null}
          </article>
        </section>

        
<section className="bigcash-workspace-panel" hidden={bigCashWorkspaceTab !== 'receipts'}>
          <article className="bigcash-card bigcash-movements">
            <header>
              <div>
                <span>RESPALDO DOCUMENTAL</span>
                <h3><span className="bigcash-title-icon blue"><MiniIcon kind="report" /></span>Comprobantes y recibos</h3>
                <p>Incluye comprobantes subidos a la Hoja Flexible y recibos generados por Caja Grande.</p>
              </div>
              <div className="bigcash-header-total"><small>Resultados</small><strong>{receiptBrowserData.total}</strong></div>
            </header>
            {renderBigCashRangeOnly('receipts', 'Fecha del movimiento')}
            <div className="bigcash-toolbar">
              <label>
                <select value={receiptBrowserAccountKey} onChange={(event) => setReceiptBrowserAccountKey(event.target.value)}>
                  <option value="all">Todas las cuentas</option>
                  {receiptBrowserData.accounts.map((account) => (
                    <option key={account.key} value={account.key}>{account.label}</option>
                  ))}
                </select>
              </label>
              <div className="bigcash-receivables-switch" role="tablist" aria-label="Vista de comprobantes">
                <button type="button" role="tab" aria-selected={receiptBrowserView === 'gallery'} className={receiptBrowserView === 'gallery' ? 'is-active' : ''} onClick={() => setReceiptBrowserView('gallery')}>Galería</button>
                <button type="button" role="tab" aria-selected={receiptBrowserView === 'table'} className={receiptBrowserView === 'table' ? 'is-active' : ''} onClick={() => setReceiptBrowserView('table')}>Tabla</button>
              </div>
              <label className="bigcash-search">
                <input
                  value={bigCashWorkspaceQuery}
                  onChange={(event) => setBigCashWorkspaceQuery(event.target.value)}
                  placeholder="Buscar cliente, contrato, banco, nota o recibo..."
                />
                <MiniIcon kind="search" />
              </label>
            </div>
            {receiptBrowserData.error ? <p className="status">{receiptBrowserData.error}</p> : null}
            {receiptBrowserView === 'gallery' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 14 }}>
                {receiptBrowserData.rows.map((row) => {
                  const linkedMovement = row.cashMovementId ? cashMovements.find((movement) => String(movement?.id ?? '') === String(row.cashMovementId)) : null;
                  return (
                    <article key={row.browserId || `${row.contractId || 'x'}-${row.ledgerEntryId || row.cashMovementId || 'y'}`} className="bigcash-card" style={{ padding: 12, margin: 0, minWidth: 0 }}>
                      {row.attachment?.url ? (
                        <button
                          type="button"
                          onClick={() => window.open(row.attachment?.url, '_blank', 'noopener,noreferrer')}
                          style={{ width: '100%', height: 150, border: 0, borderRadius: 12, overflow: 'hidden', padding: 0, background: '#f4f6fa', cursor: 'pointer' }}
                          title="Abrir comprobante"
                        >
                          <img
                            src={row.attachment?.url}
                            alt={`Comprobante ${row.contractCode || ''}`}
                            loading="lazy"
                            decoding="async"
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (linkedMovement) printCashReceipt(linkedMovement);
                          }}
                          disabled={!linkedMovement}
                          style={{ width: '100%', height: 150, border: '1px dashed #cbd5e1', borderRadius: 12, overflow: 'hidden', padding: 16, background: '#f8fafc', cursor: linkedMovement ? 'pointer' : 'default', display: 'grid', alignContent: 'center', justifyItems: 'center', gap: 6 }}
                          title="Abrir recibo"
                        >
                          <span className="bigcash-title-icon blue" style={{ width: 42, height: 42 }}><MiniIcon kind="report" /></span>
                          <strong style={{ textAlign: 'center' }}>{row.cashReceiptCode || 'RECIBO'}</strong>
                          <small style={{ textAlign: 'center' }}>Recibo generado por el sistema</small>
                        </button>
                      )}
                      <div style={{ display: 'grid', gap: 4, marginTop: 10 }}>
                        <strong style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{row.customerName || 'Cliente'}</strong>
                        <small>{row.sourceKind === 'attachment' ? 'Comprobante adjunto' : 'Recibo del sistema'}</small>
                        <small>Contrato {row.contractCode || '-'} · {formatDate(row.createdAt)}</small>
                        <small>{getPaymentMethodLabel(row)} · {formatBs(row.amountBs)}</small>
                        <small>{row.cashReceiptCode ? `Recibo ${row.cashReceiptCode}` : 'Sin recibo de caja vinculado'}</small>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                        {row.attachment?.url ? (
                          <button type="button" className="accounting-inline-action" onClick={() => window.open(row.attachment?.url, '_blank', 'noopener,noreferrer')}>Abrir imagen</button>
                        ) : null}
                        {linkedMovement ? (
                          <button type="button" className="accounting-inline-action" onClick={() => printCashReceipt(linkedMovement)}>Ver recibo</button>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
                {receiptBrowserData.rows.length === 0 ? <p className="status">{receiptBrowserData.loading ? 'Cargando comprobantes...' : 'No hay comprobantes o recibos en este período.'}</p> : null}
              </div>
            ) : (
              <div className="bigcash-table-wrap">
                <table className="accounting-table bigcash-table" style={{ tableLayout: 'fixed', width: '100%' }}>
                  <thead>
                    <tr>
                      <th style={{ width: 110 }}>Fecha</th>
                      <th>Cliente / contrato</th>
                      <th>Respaldo</th>
                      <th style={{ width: 140 }}>Cuenta</th>
                      <th style={{ width: 110 }}>Monto</th>
                      <th style={{ width: 130 }}>Registrado por</th>
                      <th style={{ width: 110 }}>Recibo</th>
                      <th style={{ width: 120 }}>Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receiptBrowserData.rows.map((row) => {
                      const linkedMovement = row.cashMovementId ? cashMovements.find((movement) => String(movement?.id ?? '') === String(row.cashMovementId)) : null;
                      return (
                        <tr key={row.browserId || `${row.contractId || 'x'}-${row.ledgerEntryId || row.cashMovementId || 'y'}`}>
                          <td><strong style={{ display: 'block' }}>{formatDate(row.createdAt)}</strong><small style={{ display: 'block' }}>{getHourLabel(row.createdAt)}</small></td>
                          <td><strong style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{row.customerName || 'Cliente'}</strong><small style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>Contrato {row.contractCode || '-'}</small></td>
                          <td><strong style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{row.note || row.typeLabel || 'Comprobante'}</strong><small style={{ display: 'block' }}>{row.sourceKind === 'attachment' ? 'Comprobante adjunto' : 'Recibo del sistema'}</small></td>
                          <td><span className={`payment-method-pill ${getPaymentMethodMeta(row.paymentMethod).className}`} style={{ display: 'inline-flex', maxWidth: '100%', whiteSpace: 'normal', wordBreak: 'break-word' }}>{getPaymentMethodLabel(row)}</span></td>
                          <td className="amount">{formatBs(row.amountBs)}</td>
                          <td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{row.createdByName || 'Sistema'}</td>
                          <td>{row.cashReceiptCode || '-'}</td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {row.attachment?.url ? <button type="button" className="accounting-inline-action" onClick={() => window.open(row.attachment?.url, '_blank', 'noopener,noreferrer')}>Imagen</button> : null}
                              {linkedMovement ? <button type="button" className="accounting-inline-action" onClick={() => printCashReceipt(linkedMovement)}>Recibo</button> : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {receiptBrowserData.rows.length === 0 ? <tr><td colSpan={8}><p className="status">{receiptBrowserData.loading ? 'Cargando comprobantes...' : 'No hay comprobantes o recibos en este período.'}</p></td></tr> : null}
                  </tbody>
                </table>
              </div>
            )}
            {receiptBrowserData.total > receiptBrowserData.rows.length ? (
              <small className="bigcash-action-muted">Mostrando {receiptBrowserData.rows.length} de {receiptBrowserData.total} respaldos. Ajusta las fechas para ver otro período.</small>
            ) : null}
          </article>
        </section>


        <section className="bigcash-card bigcash-vip-prepaid-card" hidden={bigCashWorkspaceTab !== 'prepaid'}>
          <header>
            <div>
              <span>Clientes VIP</span>
              <h3><span className="bigcash-title-icon blue"><MiniIcon kind="lock" /></span>Saldos prepago no físicos</h3>
              <p>Crédito de clientes VIP. Se consume en contratos, pero no representa dinero nuevo en Caja Grande.</p>
            </div>
            <div className="bigcash-vip-summary" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <span><small>Saldo disponible</small><strong>{formatBs(totalPrepaidBalanceBs)}</strong></span>
              <span><small>Consumido</small><strong>{formatBs(totalPrepaidUsedBs)}</strong></span>
              <button type="button" className="primary-button" onClick={openVipTopUp}>+ Recargar saldo VIP</button>
            </div>
          </header>

          {renderBigCashWorkspaceSearch('Buscar cliente VIP, contrato o movimiento...', 'prepaid', 'Fecha del movimiento')}
          <div style={{ display: 'flex', gap: 10, alignItems: 'end', flexWrap: 'wrap', margin: '0 0 14px' }}>
            <label style={{ minWidth: 280, display: 'grid', gap: 5 }}><small>Cliente para estado de cuenta</small><select value={vipReportClientId || prepaidClientRows[0]?.id || ''} onChange={(event) => setVipReportClientId(event.target.value)}>{prepaidClientRows.map((row) => <option key={row.id} value={row.id}>{row.name} · {formatBs(row.balanceBs)}</option>)}</select></label>
            <button type="button" className="ghost-button" onClick={() => setShowVipReport(true)} disabled={!prepaidClientRows.length}>Reporte de movimientos</button>
            <button type="button" className="ghost-button" onClick={exportVipReportWorkbook} disabled={!prepaidClientRows.length || isExportingVipReport}>{isExportingVipReport ? 'Generando Excel...' : 'Excel de movimientos'}</button>
          </div>
          <VipAccountWorkspace clientId={selectedVipReportClient?.id || ''} enabled={bigCashWorkspaceTab === 'prepaid'} currentUser={currentUser} />
          <details className="vip-account-history">
          <summary>Historial general de movimientos VIP</summary>
          <div className="bigcash-table-wrap bigcash-vip-table-wrap">
            <table className="accounting-table bigcash-table bigcash-vip-table">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Cliente VIP</th>
                  <th>Movimiento</th>
                  <th>Contrato / Orden</th>
                  <th>Monto</th>
                  <th>Saldo</th>
                </tr>
              </thead>
              <tbody>
                {visiblePrepaidRows.map((row) => (
                  <tr key={row.id}>
                    <td>{formatDate(row.createdAt)} <small>{getHourLabel(row.createdAt)}</small></td>
                    <td>
                      <strong>{row.customerName}</strong>
                      <small>{row.client.whatsapp || row.client.phone || 'Sin telefono'}</small>
                    </td>
                    <td>
                      <strong>{row.description || (row.amountBs >= 0 ? 'Abono prepago' : 'Consumo prepago')}</strong>
                      {row.paymentMethodLabel ? <small>{row.paymentMethodLabel}{row.receiptCode ? ` · ${row.receiptCode}` : ''}</small> : null}
                      {row.amountBs > 0 && !row.rental ? (
                        <small className="cash-linked-reference">Saldo inicial o abono registrado en cliente</small>
                      ) : null}
                    </td>
                    <td>
                      <strong>{row.reference}</strong>
                      {row.eventDate ? <small>Evento {formatDate(row.eventDate)}</small> : null}
                    </td>
                    <td className={row.amountBs < 0 ? 'negative amount' : 'amount'}>
                      {row.amountBs < 0 ? `- ${formatBs(Math.abs(row.amountBs))}` : formatBs(row.amountBs)}
                    </td>
                    <td className="amount">{formatBs(row.balanceAfterBs)}</td>
                  </tr>
                ))}
                {visiblePrepaidRows.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      <p className="status">{bigCashWorkspaceQuery ? 'No se encontraron movimientos prepago con ese criterio.' : 'Aún no hay clientes VIP con cuenta prepago activa.'}</p>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          </details>
        </section>

        <section className="bigcash-workspace-stack">
          <article className="bigcash-card bigcash-command-card receivables" hidden={bigCashWorkspaceTab !== 'receivables'}>
            <header>
              <div>
                <span>01 · Seguimiento</span>
                <h3>
                  <span className="bigcash-title-icon orange"><MiniIcon kind="info" /></span>
                  {receivablesView === 'pending' ? 'Contratos por cobrar' : 'Contratos cobrados y finalizados'}
                </h3>
                <p>
                  {receivablesView === 'pending'
                    ? 'Contratos con saldo pendiente, cliente, responsable y fecha de evento.'
                    : 'Historial de contratos sin saldo pendiente y finalizados administrativamente.'}
                </p>
              </div>
              <div className="bigcash-receivables-header-actions">
                <div className="bigcash-header-total">
                  <small>{receivablesView === 'pending' ? 'Pendiente en resultados' : 'Total liquidado en resultados'}</small>
                  <strong>{formatBs(receivablesView === 'pending' ? visibleReceivableTotalBs : visibleFinalizedReceivableTotalBs)}</strong>
                </div>
                {receivablesView === 'pending' ? (
                  <button
                    type="button"
                    className="primary-button bigcash-generate-report-button"
                    onClick={exportPendingReceivablesWorkbook}
                    disabled={visibleReceivableRows.length === 0}
                  >
                    Generar reporte
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary-button bigcash-generate-report-button"
                    onClick={openFinalizedReceivablesReport}
                    disabled={visibleFinalizedReceivableRows.length === 0 || loadingFinalizedCollectionIds.length > 0}
                  >
                    {loadingFinalizedCollectionIds.length > 0 ? 'Verificando cobros...' : 'Generar reporte'}
                  </button>
                )}
              </div>
            </header>
            <div className="bigcash-receivables-switch" role="tablist" aria-label="Estado de cobro de contratos">
              <button
                type="button"
                role="tab"
                aria-selected={receivablesView === 'pending'}
                className={receivablesView === 'pending' ? 'is-active' : ''}
                onClick={() => setReceivablesView('pending')}
              >
                Por cobrar <b>{pendingReceivableRows.length}</b>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={receivablesView === 'finalized'}
                className={receivablesView === 'finalized' ? 'is-active' : ''}
                onClick={() => setReceivablesView('finalized')}
              >
                Cobrados y finalizados <b>{finalizedReceivableRows.length}</b>
              </button>
            </div>
            {renderBigCashWorkspaceSearch(
              'Buscar contrato, cliente o responsable...',
              'receivables',
              'Fecha del evento',
              receivablesView === 'pending' ? visibleReceivableRows.length : visibleFinalizedReceivableRows.length,
              '',
            )}
            {finalizedCollectionsError && receivablesView === 'finalized' ? (
              <p className="status error">{finalizedCollectionsError}</p>
            ) : null}
            <div className="bigcash-table-wrap bigcash-command-table-wrap bigcash-receivables-scroll" tabIndex={0} role="region" aria-label="Contratos y cobros">
              <table className={`accounting-table bigcash-table bigcash-command-table bigcash-receivables-table ${receivablesView === 'pending' ? 'is-pending' : 'is-finalized'}`}>
                <thead>
                  {receivablesView === 'pending' ? (
                    <tr>
                      <th>Contrato</th>
                      <th>Cliente</th>
                      <th>Responsable</th>
                      <th>Fecha evento</th>
                      <th>Total contrato</th>
                      <th>Pagado</th>
                      <th>Saldo contrato</th>
                      <th>Transporte</th>
                      <th>Daños / faltantes</th>
                      <th>Ítems por devolver</th>
                      <th>Total a cobrar</th>
                      <th>Acciones</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>Contrato</th>
                      <th>Cliente</th>
                      <th>Responsable</th>
                      <th>Fecha evento</th>
                      <th>Total contrato</th>
                      <th>Pagado</th>
                      <th>Transporte</th>
                      <th>Cobro extra</th>
                      <th>Daños / faltantes</th>
                      <th>Total liquidado</th>
                      <th>Fecha finalización</th>
                      <th>Finalizado por</th>
                      <th>Cobros</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {receivablesView === 'pending' ? visibleReceivableRows.map((row) => (
                      <tr key={row.id}>
                        <td><strong>{row.contractCode}</strong></td>
                        <td><strong>{row.customerName}</strong></td>
                        <td>{row.responsibleName}</td>
                        <td>{formatDate(row.eventDate)}</td>
                        <td className="amount">{formatBs(row.totalBs)}</td>
                        <td className="amount">{formatBs(row.paidBs)}</td>
                        <td className="amount">{formatBs(row.contractPendingBs)}</td>
                        <td className="amount">{formatBs(row.transportPendingBs)}</td>
                        <td className="amount">{formatBs(row.damagePendingBs)}</td>
                        <td className="bigcash-pending-return-cell">
                          {Array.isArray(row.pendingReturnItems) && row.pendingReturnItems.length > 0 ? (
                            <div className="bigcash-pending-return-list">
                              {row.pendingReturnItems.map((line, index) => (
                                <span
                                  key={`${row.id}-pending-return-${line?.itemId || index}`}
                                  className="bigcash-pending-return-chip"
                                  title={`${Math.trunc(toNumber(line?.quantity))} × ${line?.itemName || 'Ítem'}`}
                                >
                                  <b>{Math.trunc(toNumber(line?.quantity))}×</b>
                                  <span>{line?.itemName || 'Ítem'}</span>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="bigcash-pending-return-empty">—</span>
                          )}
                        </td>
                        <td className="amount bigcash-total-due">{formatBs(row.pendingBs)}</td>
                        <td>{row.isLegacy ? renderLegacyFinancialActions(row) : <button type="button" className="accounting-inline-action" onClick={() => openCollectAction(row)}>Cobrar</button>}</td>
                      </tr>
                    )) : visibleFinalizedReceivableRows.flatMap((row) => {
                      const isExpanded = expandedFinalizedReceivableId === row.id;
                      const isLoadingCollections = loadingFinalizedCollectionIds.includes(String(row.id));
                      return [
                        <tr key={row.id} className="bigcash-finalized-receivable-row">
                          <td><strong>{row.contractCode}</strong></td>
                          <td><strong>{row.customerName}</strong></td>
                          <td>{row.responsibleName}</td>
                          <td>{formatDate(row.eventDate)}</td>
                          <td className="amount bigcash-finalized-money">{formatBs(row.totalBs)}</td>
                          <td className="amount bigcash-finalized-money">{formatBs(row.paidBs)}</td>
                          <td className="amount bigcash-finalized-money">{formatBs(row.transportBs)}</td>
                          <td className="amount bigcash-finalized-money">{formatBs(row.extraBs)}</td>
                          <td className="amount bigcash-finalized-money">{formatBs(row.damageBs)}</td>
                          <td className="amount bigcash-total-liquidated">{formatBs(row.settledBs)}</td>
                          <td className="bigcash-finalized-date">{formatDate(row.finalizedAt)}</td>
                          <td className="bigcash-finalized-by">{row.finalizedByName || '-'}</td>
                          <td className="bigcash-receivable-actions">
                            {row.isLegacy ? <button type="button" className="accounting-inline-action is-secondary" onClick={() => openLegacyEconomicEdit(row)}>Editar</button> : <button
                              type="button"
                              className="accounting-inline-action"
                              onClick={() => toggleFinalizedCollections(row)}
                            >
                              {isExpanded
                                ? 'Ocultar cobros'
                                : row.collectionsLoaded
                                  ? `Ver cobros (${row.collectionMovements.length})`
                                  : 'Ver cobros'}
                            </button>}
                          </td>
                        </tr>,
                        isExpanded ? (
                          <tr key={`${row.id}-collections`} className="collection-history-row">
                            <td colSpan={13} className="collection-history-cell">
                              <ContractCollectionHistory
                                contractCode={row.contractCode}
                                movements={row.collectionMovements}
                                loading={isLoadingCollections}
                                formatDate={formatDate}
                                formatBs={formatBs}
                                getHourLabel={getHourLabel}
                              />
                            </td>
                          </tr>
                        ) : null,
                      ].filter(Boolean);
                    })}
                  {receivablesView === 'pending' && visibleReceivableRows.length === 0 ? (
                    <tr><td colSpan={12}><p className="status">No se encontraron contratos por cobrar con ese criterio.</p></td></tr>
                  ) : null}
                  {receivablesView === 'finalized' && visibleFinalizedReceivableRows.length === 0 ? (
                    <tr><td colSpan={13}><p className="status">No se encontraron contratos cobrados y finalizados con ese criterio.</p></td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </article>

          <article className="bigcash-card bigcash-command-card guarantees" hidden={bigCashWorkspaceTab !== 'guarantees'}>
            <header>
              <div>
                <span>02 · Control</span>
                <h3>
                  <span className="bigcash-title-icon violet"><MiniIcon kind="lock" /></span>
                  {guaranteesView === 'pending' ? 'Garantías pendientes y por devolver' : 'Garantías devueltas y finalizadas'}
                </h3>
                <p>
                  {guaranteesView === 'pending'
                    ? 'Distingue lo acordado, lo efectivamente pagado, lo ya devuelto y el saldo todavía pendiente.'
                    : 'Solo garantías completamente liquidadas, respaldadas por sus movimientos y recibos de Caja Grande.'}
                </p>
              </div>
              <div className="bigcash-receivables-header-actions">
                {guaranteesView === 'pending' ? (
                  <>
                    <div className="bigcash-header-total">
                      <small>Saldo real por devolver</small>
                      <strong>{formatBs(visibleGuaranteePendingRefundBs)}</strong>
                    </div>
                    <div className="bigcash-header-total is-secondary">
                      <small>Garantía aún no pagada</small>
                      <strong>{formatBs(visibleGuaranteeUnpaidBs)}</strong>
                    </div>
                  </>
                ) : (
                  <div className="bigcash-header-total">
                    <small>Total resuelto</small>
                    <strong>{formatBs(visibleReturnedGuaranteeTotalBs)}</strong>
                  </div>
                )}
                <button
                  type="button"
                  className="primary-button bigcash-generate-report-button"
                  onClick={exportGuaranteesWorkbook}
                  disabled={isExportingGuarantees || (guaranteesView === 'pending' ? visibleGuaranteeRows.length === 0 : visibleReturnedGuaranteeRows.length === 0)}
                >
                  {isExportingGuarantees ? 'Generando...' : 'Generar reporte'}
                </button>
              </div>
            </header>
            <div className="bigcash-receivables-switch" role="tablist" aria-label="Estado de las garantías">
              <button
                type="button"
                role="tab"
                aria-selected={guaranteesView === 'pending'}
                className={guaranteesView === 'pending' ? 'is-active' : ''}
                onClick={() => setGuaranteesView('pending')}
              >
                Pendientes / por devolver <b>{guaranteesToReturnRows.length}</b>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={guaranteesView === 'returned'}
                className={guaranteesView === 'returned' ? 'is-active' : ''}
                onClick={() => setGuaranteesView('returned')}
              >
                Devueltas y finalizadas <b>{returnedGuaranteeRows.length}</b>
              </button>
            </div>
            {renderBigCashWorkspaceSearch(
              'Buscar contrato, cliente, responsable o estado...',
              'guarantees',
              'Fecha del evento',
              guaranteesView === 'pending' ? visibleGuaranteeRows.length : visibleReturnedGuaranteeRows.length,
              '',
            )}
            <div className={`bigcash-table-wrap bigcash-command-table-wrap bigcash-guarantees-table-wrap is-${guaranteesView}`}>
              <table className={`accounting-table bigcash-table bigcash-command-table bigcash-guarantees-table is-${guaranteesView}`}>
                <thead>
                  {guaranteesView === 'pending' ? (
                    <tr>
                      <th>Contrato</th>
                      <th>Cliente</th>
                      <th>Responsable</th>
                      <th>Situación</th>
                      <th>Acordada</th>
                      <th>Pagada</th>
                      <th>Aplicado</th>
                      <th>Ya devuelto</th>
                      <th>Saldo por devolver</th>
                      <th>Falta pagar</th>
                      <th />
                    </tr>
                  ) : (
                    <tr>
                      <th>Contrato</th>
                      <th>Cliente</th>
                      <th>Responsable</th>
                      <th>Fecha evento</th>
                      <th>Fecha resolución</th>
                      <th>Resultado</th>
                      <th>Garantía pagada</th>
                      <th>Aplicado</th>
                      <th>Devuelto</th>
                      <th>Método / recibo</th>
                      <th>Registrado por</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {guaranteesView === 'pending' ? visibleGuaranteeRows.map((row) => (
                    <tr key={row.id} className={row.isReadyToReturn ? 'guarantee-ready-row' : ''}>
                      <td><strong>{row.contractCode}</strong><small>{formatDate(row.eventDate)}</small></td>
                      <td><strong>{row.customerName}</strong></td>
                      <td>{row.responsibleName}</td>
                      <td><span className={`bigcash-status-pill ${row.isReadyToReturn ? 'ready' : 'waiting'}`}>{row.statusLabel}</span></td>
                      <td className="amount">{formatBs(row.declaredBs)}</td>
                      <td className="amount"><strong>{formatBs(row.guaranteePaidBs)}</strong><small>{row.paymentMethodLabel}</small></td>
                      <td className="amount">{formatBs(row.appliedBs)}</td>
                      <td className="amount">{formatBs(row.refundedBs)}</td>
                      <td className="amount"><strong>{formatBs(row.refundableBs)}</strong></td>
                      <td className="amount">{formatBs(row.unvalidatedBs)}</td>
                      <td>
                        <div className="bigcash-receivable-actions">
                        {row.isLegacy && row.unvalidatedBs > 0.009 ? (
                          <button type="button" className="accounting-inline-action" onClick={() => openCollectAction({ ...row, pendingBs: row.unvalidatedBs, totalBs: row.declaredBs, paidBs: row.guaranteePaidBs, guaranteeBs: row.guaranteePaidBs, penaltiesBs: 0, collectionTarget: 'guarantee_collect', status: 'Garantía por cobrar' })}>Cobrar garantía</button>
                        ) : row.isReadyToReturn && row.isMoneyHeld ? (
                          <button
                            type="button"
                            className="accounting-inline-action"
                            onClick={() => openGuaranteeRefund(row)}
                            disabled={isSubmittingCash}
                            title="Devolver garantía y generar recibo"
                          >
                            Devolver
                          </button>
                        ) : (
                          <span className="bigcash-action-muted">{row.isMoneyHeld ? 'No listo' : 'Sin dinero'}</span>
                        )}
                        {row.isLegacy ? <button type="button" className="accounting-inline-action is-secondary" onClick={() => openLegacyEconomicEdit(row)}>Editar</button> : null}
                        </div>
                      </td>
                    </tr>
                  )) : visibleReturnedGuaranteeRows.map((row) => (
                    <tr key={row.id}>
                      <td><strong>{row.contractCode}</strong><small>{row.orderCode}</small></td>
                      <td><strong>{row.customerName}</strong></td>
                      <td>{row.responsibleName}</td>
                      <td>{formatDate(row.eventDate)}</td>
                      <td><strong>{formatDate(row.returnedAt)}</strong><small>{getLongHourLabel(row.returnedAt)}</small></td>
                      <td><span className="bigcash-status-pill ready">{row.statusLabel}</span></td>
                      <td className="amount">{formatBs(row.guaranteePaidBs)}</td>
                      <td className="amount">{formatBs(row.appliedBs)}</td>
                      <td className="amount"><strong>{formatBs(row.refundedBs)}</strong></td>
                      <td><strong>{row.paymentMethodLabel}</strong><small>{row.receiptCodes || 'Sin recibo registrado'}</small></td>
                      <td>{row.registeredBy}{row.isLegacy ? <button type="button" className="accounting-inline-action is-secondary" onClick={() => openLegacyEconomicEdit(row)}>Editar</button> : null}</td>
                    </tr>
                  ))}
                  {guaranteesView === 'pending' && visibleGuaranteeRows.length === 0 ? (
                    <tr><td colSpan={11}><p className="status">No se encontraron garantías pendientes o por devolver con ese criterio.</p></td></tr>
                  ) : null}
                  {guaranteesView === 'returned' && visibleReturnedGuaranteeRows.length === 0 ? (
                    <tr><td colSpan={11}><p className="status">No se encontraron garantías finalizadas con ese criterio.</p></td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </article>
        </section>

        <section className="bigcash-card bigcash-return-issues-card" hidden={bigCashWorkspaceTab !== 'issues'}>
          <header>
            <div>
              <span>03 - Recepción</span>
              <h3><span className="bigcash-title-icon orange"><MiniIcon kind="info" /></span>Daños y faltantes por contrato</h3>
              <p>{returnIssuesView === 'pending' ? 'Cargos al cliente que todavía deben cobrarse.' : 'Historial de cargos cobrados, cubiertos o liquidados internamente.'}</p>
            </div>
            <div className="bigcash-receivables-header-actions">
              <div className="bigcash-header-total">
                <small>{returnIssuesView === 'pending' ? 'Pendiente en resultados' : 'Total liquidado en resultados'}</small>
                <strong>{formatBs(visibleReturnIssueTotalBs)}</strong>
              </div>
              <button type="button" className="bigcash-export-button" onClick={() => setShowReturnIssuesReport(true)} disabled={visibleReturnIssueContractRows.length === 0}>Generar reporte</button>
            </div>
          </header>
          <div className="bigcash-receivables-switch" role="tablist" aria-label="Estado de daños y faltantes">
            <button type="button" role="tab" aria-selected={returnIssuesView === 'pending'} className={returnIssuesView === 'pending' ? 'is-active' : ''} onClick={() => setReturnIssuesView('pending')}>
              Por cobrar <b>{pendingReturnIssueContractRows.length}</b>
            </button>
            <button type="button" role="tab" aria-selected={returnIssuesView === 'settled'} className={returnIssuesView === 'settled' ? 'is-active' : ''} onClick={() => setReturnIssuesView('settled')}>
              Cobrados y liquidados <b>{settledReturnIssueContractRows.length}</b>
            </button>
          </div>
          {renderBigCashWorkspaceSearch('Buscar contrato, cliente, ítem o novedad...', 'issues', 'Fecha de recepción', visibleReturnIssueContractRows.length, '')}
          <div className="bigcash-table-wrap bigcash-command-table-wrap bigcash-return-issues-table-wrap">
            <table
              className="accounting-table bigcash-table bigcash-command-table bigcash-return-issues-table"
            >
              <thead>
                <tr>
                  <th>Contrato</th>
                  <th>Cliente</th>
                  <th>Responsable</th>
                  <th>Recepción</th>
                  <th>Ítems</th>
                  <th>Novedades</th>
                  <th>Penalización</th>
                  <th>Liquidado</th>
                  <th>Pendiente</th>
                  <th>Estado</th>
                  <th>Acción</th>
                </tr>
              </thead>
              <tbody>
                {visibleReturnIssueContractRows.map((group) => (
                  <tr key={group.id}>
                    <td>
                      <strong>{group.contractCode || group.orderCode}</strong>
                      {!group.isLegacy ? <small>{group.orderCode || 'Sin OS'}</small> : null}
                    </td>
                    <td>
                      <strong title={group.customerName}>{group.customerName}</strong>
                    </td>
                    <td title={group.responsibleName || '-'}>
                      <strong>{group.responsibleName || '-'}</strong>
                    </td>
                    <td>
                      <strong>{formatDate(group.returnedAt)}</strong>
                      <small>{getLongHourLabel(group.returnedAt)}</small>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="accounting-inline-action return-issue-items-button"
                        onClick={() => setReturnIssueDetailGroup(group)}
                        title="Ver los ítems con daños o faltantes"
                      >
                        {group.itemCount} ítem{group.itemCount === 1 ? '' : 's'}
                      </button>
                    </td>
                    <td>
                      <div className="return-issue-novelty" title={`${group.damagedQty} dañada(s) · ${group.missingQty} faltante(s)`}>
                        <span className="is-damage">{group.damagedQty} dañ.</span>
                        <span className="is-missing">{group.missingQty} falt.</span>
                      </div>
                    </td>
                    <td className="amount"><strong>{formatBs(group.penaltyBs)}</strong></td>
                    <td className="amount">{formatBs(group.settledDamageBs)}</td>
                    <td className="amount"><strong>{formatBs(group.pendingDamageBs)}</strong></td>
                    <td>
                      <span className={`bigcash-status-pill return-issue-status ${group.pendingDamageBs > 0.009 ? 'waiting' : 'ready'}`}>
                        {group.stateLabel}
                      </span>
                    </td>
                    <td>
                      <div className="bigcash-receivable-actions">
                      <button
                        type="button"
                        className="accounting-inline-action return-issue-detail-button"
                        onClick={() => setReturnIssueDetailGroup(group)}
                        title="Abrir detalle completo del contrato"
                      >
                        Ver
                      </button>
                      {group.isLegacy && group.pendingDamageBs > 0.009 ? <button type="button" className="accounting-inline-action" onClick={() => openCollectAction({ ...group, pendingBs: group.pendingDamageBs, totalBs: group.penaltyBs, paidBs: group.settledDamageBs, guaranteeBs: toNumber(group.legacySource?.guaranteeHeldBs), penaltiesBs: group.penaltyBs, collectionTarget: 'damage', status: 'Daños / pérdidas' })}>Cobrar</button> : null}
                      {group.isLegacy ? <button type="button" className="accounting-inline-action is-secondary" onClick={() => openLegacyEconomicEdit(group)}>Editar</button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
                {visibleReturnIssueContractRows.length === 0 ? (
                  <tr><td colSpan={11}><p className="status">No se encontraron daños o faltantes {returnIssuesView === 'pending' ? 'por cobrar' : 'liquidados'} con ese criterio.</p></td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>

        {bigCashWorkspaceTab === 'movements' ? (
        <section className="bigcash-operations-grid">
          <article className="bigcash-card bigcash-movements">
            <header>
              <div>
                <h3><span className="bigcash-title-icon blue"><CashIcon kind="table" /></span>Movimientos de Caja Grande</h3>
                <p>
                  {operationsLoading
                    ? 'Cargando historial contable...'
                    : cashMovementMeta?.truncated
                      ? `Historial reciente: ${cashMovementMeta.visible} de ${cashMovementMeta.total} movimientos. Los saldos consideran todo el historial.`
                      : `${filteredBigCashRows.length} movimiento${filteredBigCashRows.length === 1 ? '' : 's'} en el período seleccionado.`}
                </p>
              </div>
              <button
                type="button"
                className="bigcash-export-button"
                onClick={() => printCashHistoryReport({
                  cashBoxType: 'BIG_CASH',
                  rows: filteredBigCashRows,
                  title: 'Libro de Caja Grande',
                  dateFrom: bigCashMovementRange.dateFrom,
                  dateTo: bigCashMovementRange.dateTo,
                })}
              >
                <MiniIcon kind="report" />
                Reporte
              </button>
            </header>
            {renderBigCashRangeOnly('movements', 'Fecha del movimiento')}
            <div className="bigcash-toolbar">
              <label>
                <select value={bigCashTypeFilter} onChange={(event) => setBigCashTypeFilter(event.target.value)}>
                  <option value="all">Todas las categorías</option>
                  <option value="income">Ingresos operativos</option>
                  <option value="guarantee">Garantías retenidas</option>
                  <option value="transfer">Retiros</option>
                </select>
              </label>
              <label>
                <select value={bigCashPeriod} onChange={(event) => {
                  const nextPeriod = event.target.value;
                  setBigCashPeriod(nextPeriod);
                  if (nextPeriod !== 'custom') {
                    const nextRange = getPeriodRange(selectedDate, nextPeriod);
                    setBigCashWorkspaceRanges((current) => ({ ...current, movements: nextRange }));
                  }
                }}>
                  <option value="recent">Últimos 90 días</option>
                  <option value="day">Día</option>
                  <option value="week">Semana</option>
                  <option value="month">Mes</option>
                  <option value="custom">Rango personalizado</option>
                </select>
              </label>
              <label className="bigcash-search">
                <input
                  value={bigCashQuery}
                  onChange={(event) => setBigCashQuery(event.target.value)}
                  placeholder="Buscar concepto, contrato, recibo..."
                />
                <MiniIcon kind="search" />
              </label>
            </div>

            <div className="bigcash-table-wrap">
              <table className="accounting-table bigcash-table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Tipo</th>
                    <th>Concepto</th>
                    <th>Referencia</th>
                    <th>Método</th>
                    <th>Ingreso</th>
                    <th>Retiro</th>
                    <th>Saldo</th>
                    <th>Usuario</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {filteredBigCashRows.map((movement, index) => {
                    const meta = getBigCashMovementType(movement);
                    const paymentMeta = getPaymentMethodMeta(movement.paymentMethod);
                    const hasTransportRevenue = toNumber(movement?.transportRevenueBs) > 0
                      || String(movement?.accountingTag ?? '') === 'transport_revenue'
                      || String(movement?.category ?? '').toLowerCase() === 'transporte_cobrado'
                      || String(movement?.type ?? '').toLowerCase() === 'ingreso_transporte_cliente';
                    return (
                      <tr key={movement.id} className={isVoidedCashMovement(movement) ? 'cash-row-voided' : ''}>
                        <td style={{ verticalAlign: 'top' }}><strong style={{ display: 'block' }}>{formatDate(movement.createdAt)}</strong><small style={{ display: 'block' }}>{getHourLabel(movement.createdAt)}</small></td>
                        <td><span className={`bigcash-type-icon ${meta.className}`}><MiniIcon kind={meta.icon} /></span></td>
                        <td>
                          <strong>{movement.description}</strong>
                          {hasTransportRevenue ? (
                            <small className="cash-linked-reference">
                              Transporte cobrado en {getMovementReference(movement)}
                            </small>
                          ) : null}
                        </td>
                        <td>{getMovementReference(movement)}</td>
                        <td><span className={`payment-method-pill ${paymentMeta.className}`}>{getPaymentMethodLabel(movement)}</span></td>
                        <td className="amount">{meta.income}</td>
                        <td className="negative amount">{meta.withdrawal}</td>
                        <td>{formatBs(runningBigCashBalance(index))}</td>
                        <td><span className="bigcash-user-label">{getMovementUserLabel(movement)}</span></td>
                        <td>{renderReceiptActions(movement)}</td>
                      </tr>
                    );
                  })}
                  {filteredBigCashRows.length === 0 ? <tr><td colSpan={10}><p className="status">{operationsLoading ? 'Cargando movimientos...' : 'Sin movimientos registrados en este periodo.'}</p></td></tr> : null}
                </tbody>
              </table>
            </div>
          </article>

        </section>
        ) : null}

        {bigCashWorkspaceTab === 'voided' ? (
          <section className="bigcash-operations-grid">
            <article className="bigcash-card bigcash-movements">
              <header>
                <div>
                  <h3><span className="bigcash-title-icon orange"><MiniIcon kind="info" /></span>Movimientos anulados</h3>
                  <p>Los anulados quedan fuera de las búsquedas y totales operativos normales. Aquí se conserva su trazabilidad.</p>
                </div>
              </header>
              {renderBigCashWorkspaceSearch('Buscar concepto, contrato, recibo, usuario o motivo...', 'voided', 'Fecha original del movimiento', voidedBigCashRows.length, 'resultados')}
              <div className="bigcash-table-wrap bigcash-voided-table-wrap">
                <table className="accounting-table bigcash-table bigcash-voided-table">
                  <colgroup>
                    <col className="voided-col-date" />
                    <col className="voided-col-concept" />
                    <col className="voided-col-reference" />
                    <col className="voided-col-method" />
                    <col className="voided-col-amount" />
                    <col className="voided-col-receipt" />
                    <col className="voided-col-user" />
                    <col className="voided-col-reason" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Concepto</th>
                      <th>Referencia</th>
                      <th>Método</th>
                      <th>Monto original</th>
                      <th>Recibo</th>
                      <th>Anulado por</th>
                      <th>Motivo de anulación</th>
                    </tr>
                  </thead>
                  <tbody>
                    {voidedBigCashRows.map((movement) => {
                      const paymentMeta = getPaymentMethodMeta(movement.paymentMethod);
                      const movementLabel = movement.description || movement.category || movement.type || 'Movimiento';
                      return (
                        <tr key={movement.id} className="bigcash-voided-row">
                          <td className="voided-date-cell">
                            <strong>{formatDate(movement.createdAt)}</strong>
                            <small>{getHourLabel(movement.createdAt)}</small>
                          </td>
                          <td className="voided-concept-cell">
                            <span className="voided-status-badge">Anulado</span>
                            <strong title={movementLabel}>{movementLabel}</strong>
                          </td>
                          <td><span className="voided-reference">{getMovementReference(movement)}</span></td>
                          <td><span className={`payment-method-pill ${paymentMeta.className}`}>{getPaymentMethodLabel(movement)}</span></td>
                          <td className="amount voided-amount">{formatBs(Math.abs(toNumber(movement.amountBs)))}</td>
                          <td><span className="voided-receipt">{movement.receiptCode || movement.receipt || '-'}</span></td>
                          <td><span className="bigcash-user-label voided-user">{movement.voidedBy || getMovementUserLabel(movement)}</span></td>
                          <td><div className="voided-reason-box">{movement.voidReason || 'Sin motivo registrado'}</div></td>
                        </tr>
                      );
                    })}
                    {voidedBigCashRows.length === 0 ? <tr><td colSpan={8}><p className="status">No hay movimientos anulados en este período.</p></td></tr> : null}
                  </tbody>
                </table>
              </div>
            </article>
          </section>
        ) : null}
        {bigCashWorkspaceTab === 'daily' ? (
          <section className="bigcash-daily-report">
            <article className="bigcash-card daily-report-head">
              <div className="daily-report-head-copy">
                <span>CIERRE Y CONTROL POR DÍA</span>
                <h3><span className="bigcash-title-icon blue"><MiniIcon kind="chart" /></span>Reporte diario de Caja Grande</h3>
                <p>Consolida únicamente movimientos confirmados del día seleccionado. Los anulados y saldos de apertura quedan fuera del reporte.</p>
              </div>
              <div className="daily-report-date-control">
                <label>
                  <small>Día del reporte</small>
                  <input
                    type="date"
                    value={dailyReportDate}
                    onChange={(event) => {
                      const date = event.target.value || getInputDate();
                      setBigCashWorkspaceRanges((current) => ({ ...current, daily: { dateFrom: date, dateTo: date } }));
                      setDailyColumnFilters({});
                    }}
                  />
                </label>
                <div className="daily-report-window"><strong>00:00</strong><span>hasta</span><strong>23:59</strong><small>America/La_Paz</small></div>
                {renderAccountingReportActions('big', 'daily', { compact: true })}
              </div>
            </article>

            <article className="bigcash-card daily-sector income-sector">
              {serverDailyLoading ? <p className="status">Actualizando reporte desde el servidor...</p> : null}
              {serverDailyError ? <p className="status error">{serverDailyError}</p> : null}
              {!serverDailyLoading && dailyTableRows.length > 0 && dailyTableRows.every(row => row.fundCash == null && row.fundDigital == null) ? (
                <p className="daily-fund-notice">Estos movimientos quedan fuera del fondo operativo actual. Los pagos anteriores a su apertura no modifican los saldos de efectivo ni digital; por eso se muestran guiones.</p>
              ) : null}
              <DailyCashTable
                key={dailyReportDate}
                allRows={dailyTableRows}
                deliveryCoverage={dailyDeliveryCoverage}
                openingBalance={dailyFundTimeline.openingBalance}
                rows={visibleDailyTableRows}
                filters={dailyColumnFilters}
                onFiltersChange={setDailyColumnFilters}
                formatBs={formatBs}
                onFundIncome={() => openFundAction('in')}
                onFundDelivery={() => openFundAction('out')}
                onFundHistory={() => { setFundHistoryView('all'); setFundHistoryOpen(true); }}
              />
              <DailyGuaranteeApplications rows={dailyGuaranteeApplications} formatBs={formatBs} formatDateTime={formatDateTime} />
            </article>
          </section>
        ) : null}
        {renderFundHistoryModal()}

        {renderFundActionModal()}

        {vipTopUpModalOpen ? (
          <div className="bigcash-report-backdrop" onClick={() => !vipTopUpSubmitting && setVipTopUpModalOpen(false)}>
            <section className="bigcash-report-modal" style={{ maxWidth: 760 }} onClick={(event) => event.stopPropagation()}>
              <header className="bigcash-report-modal-head"><div><h2>Recargar saldo Prepago VIP</h2><p>El dinero entra una sola vez a Caja Grande y aumenta el crédito disponible del cliente.</p></div><button type="button" className="bigcash-report-close" onClick={() => setVipTopUpModalOpen(false)} disabled={vipTopUpSubmitting}>×</button></header>
              <form onSubmit={submitVipTopUp} style={{ padding: 22, display: 'grid', gap: 16 }}>
                <div className="accounting-form-grid two">
                  <label>Cliente VIP<select value={vipTopUpForm.clientId} onChange={(event) => setVipTopUpForm((current) => ({ ...current, clientId: event.target.value }))} required><option value="">Seleccionar cliente</option>{prepaidClientRows.map((row) => <option key={row.id} value={row.id}>{row.name} · saldo {formatBs(row.balanceBs)}</option>)}</select></label>
                  <label>Fecha<input type="date" value={vipTopUpForm.date} onChange={(event) => setVipTopUpForm((current) => ({ ...current, date: event.target.value }))} required /></label>
                  <label>Monto (Bs)<input type="number" min="0.01" step="0.01" value={vipTopUpForm.amountBs} onChange={(event) => setVipTopUpForm((current) => ({ ...current, amountBs: event.target.value }))} required /></label>
                  <label>Método<select value={vipTopUpForm.paymentMethod} onChange={(event) => setVipTopUpForm((current) => ({ ...current, paymentMethod: event.target.value, paymentAccount: event.target.value === 'qr' ? current.paymentAccount : '' }))}><option value="efectivo">Efectivo</option><option value="qr">QR</option><option value="transferencia">Transferencia</option></select></label>
                  {vipTopUpForm.paymentMethod === 'qr' ? <label>Cuenta QR<select value={vipTopUpForm.paymentAccount} onChange={(event) => setVipTopUpForm((current) => ({ ...current, paymentAccount: event.target.value }))} required><option value="">Seleccionar</option>{['CIDRE','BCP','MERCANTIL','BNB','BANCO FIE'].map((account) => <option key={account} value={account}>{account}</option>)}</select></label> : null}
                  <label style={{ gridColumn: '1 / -1' }}>Motivo<input value={vipTopUpForm.reason} onChange={(event) => setVipTopUpForm((current) => ({ ...current, reason: event.target.value }))} placeholder="Ej: RECARGA PARA EVENTOS DE AGOSTO" required /></label>
                  <label style={{ gridColumn: '1 / -1' }}>Observación adicional<textarea value={vipTopUpForm.notes} onChange={(event) => setVipTopUpForm((current) => ({ ...current, notes: event.target.value }))} rows={3} /></label>
                </div>
                {vipTopUpError ? <p className="status error">{vipTopUpError}</p> : null}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}><button type="button" className="ghost-button" onClick={() => setVipTopUpModalOpen(false)} disabled={vipTopUpSubmitting}>Cancelar</button><button type="submit" className="primary-button" disabled={vipTopUpSubmitting}>{vipTopUpSubmitting ? 'Registrando...' : 'Registrar recarga y generar recibo'}</button></div>
              </form>
            </section>
          </div>
        ) : null}
        {showVipReport && selectedVipReportClient ? (
          <div className="bigcash-report-backdrop" onClick={() => setShowVipReport(false)}>
            <section className="bigcash-report-modal" onClick={(event) => event.stopPropagation()}>
              <header className="bigcash-report-modal-head"><div><h2>Estado de Cuenta Prepago VIP</h2><p>{selectedVipReportClient.name} · rendición de recargas y consumos.</p></div><button type="button" className="bigcash-report-close" onClick={() => setShowVipReport(false)}>×</button></header>
              <div className="bigcash-report-document"><div className="bigcash-report-page">
                <header className="bigcash-report-doc-head"><div><div className="bigcash-report-brand">EL COPETÍN · CAJA GRANDE</div><h3>Estado de Cuenta Prepago VIP</h3><p>{selectedVipReportClient.name}</p></div></header>
                <section className="bigcash-report-summary"><article><small>Saldo inicial</small><strong>{formatBs(vipReportSummary.openingBs)}</strong></article><article><small>Recargas</small><strong>{formatBs(vipReportSummary.depositsBs)}</strong></article><article><small>Consumos</small><strong>{formatBs(vipReportSummary.usedBs)}</strong></article><article><small>Saldo final</small><strong>{formatBs(vipReportSummary.closingBs)}</strong></article></section>
                <div className="bigcash-table-wrap"><table className="accounting-table bigcash-table"><thead><tr><th>Fecha</th><th>Movimiento</th><th>Contrato / OS</th><th>Evento</th><th>Recarga</th><th>Consumo</th><th>Saldo</th></tr></thead><tbody>{vipReportRows.map((row) => <tr key={row.id}><td>{formatDate(row.createdAt)}<small>{getHourLabel(row.createdAt)}</small></td><td><strong>{row.description || (row.amountBs >= 0 ? 'Recarga VIP' : 'Consumo VIP')}</strong>{row.paymentMethodLabel ? <small>{row.paymentMethodLabel}{row.receiptCode ? ` · ${row.receiptCode}` : ''}</small> : null}</td><td>{row.reference}</td><td>{row.eventDate ? formatDate(row.eventDate) : '-'}</td><td className="amount">{row.amountBs > 0 ? formatBs(row.amountBs) : '-'}</td><td className="negative amount">{row.amountBs < 0 ? formatBs(Math.abs(row.amountBs)) : '-'}</td><td className="amount">{formatBs(row.balanceAfterBs)}</td></tr>)}{!vipReportRows.length ? <tr><td colSpan={7}><p className="status">Sin movimientos VIP en este rango.</p></td></tr> : null}</tbody></table></div>
              </div></div>
              <footer className="bigcash-report-modal-actions"><button type="button" className="ghost-button" onClick={() => setShowVipReport(false)}>Cerrar</button><button type="button" className="ghost-button" onClick={exportVipReportWorkbook} disabled={isExportingVipReport}>{isExportingVipReport ? 'Generando...' : 'Exportar a Excel'}</button><button type="button" className="primary-button" onClick={printVipReport}>Imprimir / guardar PDF</button></footer>
            </section>
          </div>
        ) : null}
        {showFinalizedReceivablesReport ? (
          <div className="bigcash-report-backdrop" onClick={() => setShowFinalizedReceivablesReport(false)}>
            <section className="bigcash-report-modal" onClick={(event) => event.stopPropagation()}>
              <header className="bigcash-report-modal-head">
                <div>
                  <h2>Reporte de cobros y contratos finalizados</h2>
                  <p>Vista previa del rango y filtros actualmente aplicados en Caja Grande.</p>
                </div>
                <button type="button" className="bigcash-report-close" onClick={() => setShowFinalizedReceivablesReport(false)} aria-label="Cerrar reporte">×</button>
              </header>
              <div className="bigcash-report-document">
                <div className="bigcash-report-page">
                  <header className="bigcash-report-doc-head">
                    <div>
                      <div className="bigcash-report-brand">EL COPETÍN · CAJA GRANDE</div>
                      <h3>Reporte de Cobros y Contratos Finalizados</h3>
                      <p>Seguimiento de contratos liquidados y trazabilidad de los cobros registrados.</p>
                    </div>
                    <div className="bigcash-report-meta">
                      <div><span>Periodo</span><strong>{finalizedReceivablesReportRange}</strong></div>
                      <div><span>Generado</span><strong>{new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}</strong></div>
                      <div><span>Contratos</span><strong>{visibleFinalizedReceivableRows.length}</strong></div>
                    </div>
                  </header>
                  <section className="bigcash-report-summary">
                    <article><small>Contratos encontrados</small><strong>{visibleFinalizedReceivableRows.length}</strong></article>
                    <article className="money"><small>Total liquidado</small><strong>{formatBs(visibleFinalizedReceivableTotalBs)}</strong></article>
                    <article><small>Movimientos de cobro</small><strong>{finalizedReceivablesCollectionRows.filter((row) => row.amountBs > 0).length}</strong></article>
                  </section>
                  <section className="bigcash-report-section">
                    <h4>Detalle de contratos del rango</h4>
                    <div className="bigcash-table-wrap">
                      <table className="bigcash-report-table">
                        <thead><tr><th>N°</th><th>Contrato</th><th>Cliente</th><th>Responsable</th><th>Evento</th><th>Total contrato</th><th>Pagado</th><th>Transporte</th><th>Cobro extra</th><th>Daños / faltantes</th><th>Total liquidado</th><th>Fecha finalización</th><th>Finalizado por</th></tr></thead>
                        <tbody>
                          {visibleFinalizedReceivableRows.map((row, index) => (
                            <tr key={`report-contract-${row.id}`}>
                              <td>{index + 1}</td>
                              <td><strong>{row.contractCode}</strong></td>
                              <td>{row.customerName}</td>
                              <td>{row.responsibleName}</td>
                              <td>{formatDate(row.eventDate)}</td>
                              <td className="amount">{formatBs(row.totalBs)}</td>
                              <td className="amount">{formatBs(row.paidBs)}</td>
                              <td className="amount">{formatBs(row.transportBs)}</td>
                              <td className="amount">{formatBs(row.extraBs)}</td>
                              <td className="amount">{formatBs(row.damageBs)}</td>
                              <td className="amount">{formatBs(row.settledBs)}</td>
                              <td>{formatDate(row.finalizedAt)}</td>
                              <td>{row.finalizedByName || 'Sin usuario registrado'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                  <section className="bigcash-report-section">
                    <h4>Cobros y recuperaciones realizadas</h4>
                    <div className="bigcash-table-wrap">
                      <table className="bigcash-report-table">
                        <thead><tr><th>N°</th><th>Contrato / cliente</th><th>Fecha / hora</th><th>Qué se cobró</th><th>Cómo</th><th>Monto</th><th>Recibo</th><th>Registrado por</th></tr></thead>
                        <tbody>
                          {finalizedReceivablesCollectionRows.map((movement, index) => (
                            <tr key={`report-movement-${movement.contractRow.id}-${movement.id}`}>
                              <td>{index + 1}</td>
                              <td><strong>{movement.contractRow.contractCode || movement.contractRow.orderCode}</strong><small>{movement.contractRow.customerName}</small></td>
                              <td>{movement.createdAt ? formatDate(movement.createdAt) : '-'}<small>{movement.createdAt ? getHourLabel(movement.createdAt) : ''}</small></td>
                              <td><strong>{movement.concept}</strong>{movement.description ? <small>{movement.description}</small> : null}</td>
                              <td>{movement.paymentMethodLabel || '-'}</td>
                              <td className="amount">{formatBs(movement.amountBs)}</td>
                              <td>{movement.receiptCode || '-'}</td>
                              <td>{movement.registeredBy || '-'}</td>
                            </tr>
                          ))}
                          {finalizedReceivablesCollectionRows.length === 0 ? (
                            <tr><td colSpan={8}>No se encontraron movimientos reales de Caja vinculados a estos contratos.</td></tr>
                          ) : null}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>
              </div>
              <footer className="bigcash-report-footer">
                <button type="button" className="ghost-button" onClick={() => setShowFinalizedReceivablesReport(false)}>Cerrar</button>
                <button type="button" className="ghost-button" onClick={exportFinalizedReceivablesWorkbook} disabled={isExportingFinalizedReceivables}>
                  {isExportingFinalizedReceivables ? 'Generando Excel...' : 'Exportar a Excel'}
                </button>
                <button type="button" className="primary-button" onClick={printFinalizedReceivablesReport}>Imprimir / guardar PDF</button>
              </footer>
            </section>
          </div>
        ) : null}
        {showReturnIssuesReport ? (
          <div className="bigcash-report-backdrop" onClick={() => setShowReturnIssuesReport(false)}>
            <section className="bigcash-report-modal" onClick={(event) => event.stopPropagation()}>
              <header className="bigcash-report-modal-head">
                <div>
                  <h2>Reporte de daños y faltantes</h2>
                  <p>Resumen por contrato y detalle de los ítems afectados con los filtros actualmente aplicados.</p>
                </div>
                <button type="button" className="bigcash-report-close" onClick={() => setShowReturnIssuesReport(false)} aria-label="Cerrar reporte">×</button>
              </header>
              <div className="bigcash-report-document">
                <div className="bigcash-report-page">
                  <header className="bigcash-report-doc-head">
                    <div>
                      <div className="bigcash-report-brand">EL COPETÍN · CAJA GRANDE</div>
                      <h3>{returnIssuesView === 'pending' ? 'Daños y faltantes por cobrar' : 'Daños y faltantes cobrados y liquidados'}</h3>
                      <p>Una fila por contrato. El detalle interno conserva cada ítem y su novedad.</p>
                    </div>
                    <div className="bigcash-report-meta">
                      <div><span>Periodo</span><strong>{returnIssuesReportRange}</strong></div>
                      <div><span>Generado</span><strong>{new Intl.DateTimeFormat('es-BO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date())}</strong></div>
                      <div><span>Contratos</span><strong>{visibleReturnIssueContractRows.length}</strong></div>
                    </div>
                  </header>
                  <section className="bigcash-report-summary">
                    <article><small>Contratos encontrados</small><strong>{visibleReturnIssueContractRows.length}</strong></article>
                    <article><small>Ítems afectados</small><strong>{visibleReturnIssueRows.length}</strong></article>
                    <article className="money"><small>{returnIssuesView === 'pending' ? 'Total pendiente' : 'Total liquidado'}</small><strong>{formatBs(visibleReturnIssueTotalBs)}</strong></article>
                    <article><small>Estado</small><strong>{returnIssuesView === 'pending' ? 'Por cobrar' : 'Liquidados'}</strong></article>
                  </section>
                  <section className="bigcash-report-section">
                    <h4>Resumen por contrato</h4>
                    <div className="bigcash-table-wrap">
                      <table className="bigcash-report-table">
                        <thead><tr><th>N°</th><th>Contrato / OS</th><th>Cliente</th><th>Responsable</th><th>Recepción</th><th>Ítems</th><th>Novedades</th><th>Penalización</th><th>Liquidado</th><th>Pendiente</th><th>Estado</th></tr></thead>
                        <tbody>
                          {visibleReturnIssueContractRows.map((group, index) => (
                            <tr key={`report-contract-${group.id}`}>
                              <td>{index + 1}</td>
                              <td><strong>{group.contractCode || group.orderCode}</strong><small>{group.orderCode}</small></td>
                              <td><strong>{group.customerName}</strong></td>
                              <td>{group.responsibleName || '-'}</td>
                              <td><strong>{formatDate(group.returnedAt)}</strong><small>{getLongHourLabel(group.returnedAt)}</small></td>
                              <td>{group.itemCount}</td>
                              <td><strong>{group.damagedQty}</strong> dañ. · <strong>{group.missingQty}</strong> falt.</td>
                              <td className="amount">{formatBs(group.penaltyBs)}</td>
                              <td className="amount">{formatBs(group.settledDamageBs)}</td>
                              <td className="amount">{formatBs(group.pendingDamageBs)}</td>
                              <td>{group.stateLabel}</td>
                            </tr>
                          ))}
                          {visibleReturnIssueContractRows.length === 0 ? <tr><td colSpan={11}>Sin resultados.</td></tr> : null}
                        </tbody>
                      </table>
                    </div>
                  </section>
                  <section className="bigcash-report-section">
                    <h4>Detalle de ítems por contrato</h4>
                    {visibleReturnIssueContractRows.map((group) => (
                      <div key={`report-detail-${group.id}`} className="bigcash-report-detail-card">
                        <div className="bigcash-report-detail-head">
                          <strong>Contrato {group.contractCode || group.orderCode}</strong>
                          <span>{group.customerName} · {group.itemCount} ítem{group.itemCount === 1 ? '' : 's'}</span>
                        </div>
                        <div className="bigcash-table-wrap">
                          <table className="bigcash-report-table">
                            <thead><tr><th>Ítem</th><th>Novedad</th><th>Origen</th><th>Penalización</th><th>Liquidado</th><th>Pendiente</th><th>Observación</th></tr></thead>
                            <tbody>
                              {group.items.map((row) => (
                                <tr key={`report-detail-item-${row.id}`}>
                                  <td><strong>{row.itemName}</strong></td>
                                  <td>{row.damagedQty > 0 ? `${row.damagedQty} dañado(s)` : ''}{row.damagedQty > 0 && row.missingQty > 0 ? ' / ' : ''}{row.missingQty > 0 ? `${row.missingQty} faltante(s)` : ''}</td>
                                  <td>{getReturnIssueOwnerLabel(row.chargeOwner)}</td>
                                  <td className="amount">{formatBs(row.penaltyBs)}</td>
                                  <td className="amount">{formatBs(row.settledDamageBs)}</td>
                                  <td className="amount">{formatBs(row.pendingDamageBs)}</td>
                                  <td>{row.note || 'Sin observación'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </section>
                </div>
              </div>
              <footer className="bigcash-report-footer">
                <button type="button" className="ghost-button" onClick={() => setShowReturnIssuesReport(false)}>Cerrar</button>
                <button type="button" className="ghost-button" onClick={exportReturnIssuesWorkbook} disabled={isExportingReturnIssues || visibleReturnIssueContractRows.length === 0}>{isExportingReturnIssues ? 'Generando Excel...' : 'Exportar a Excel'}</button>
                <button type="button" className="primary-button" onClick={printReturnIssuesReport} disabled={visibleReturnIssueContractRows.length === 0}>Imprimir / guardar PDF</button>
              </footer>
            </section>
          </div>
        ) : null}
        {returnIssueDetailGroup ? (
          <div className="bigcash-report-backdrop" onClick={() => setReturnIssueDetailGroup(null)}>
            <section className="bigcash-report-modal" onClick={(event) => event.stopPropagation()}>
              <header className="bigcash-report-modal-head">
                <div>
                  <h2>Daños y faltantes · Contrato {returnIssueDetailGroup.contractCode || returnIssueDetailGroup.orderCode}</h2>
                  <p>{returnIssueDetailGroup.customerName} · {returnIssueDetailGroup.itemCount} ítem{returnIssueDetailGroup.itemCount === 1 ? '' : 's'} con novedad.</p>
                </div>
                <button type="button" className="bigcash-report-close" onClick={() => setReturnIssueDetailGroup(null)} aria-label="Cerrar detalle">×</button>
              </header>
              <div className="bigcash-report-document">
                <div className="bigcash-report-page">
                  <section className="bigcash-report-summary">
                    <article><small>Ítems</small><strong>{returnIssueDetailGroup.itemCount}</strong></article>
                    <article className="money"><small>Penalización</small><strong>{formatBs(returnIssueDetailGroup.penaltyBs)}</strong></article>
                    <article className="money"><small>Liquidado</small><strong>{formatBs(returnIssueDetailGroup.settledDamageBs)}</strong></article>
                    <article className="money"><small>Pendiente</small><strong>{formatBs(returnIssueDetailGroup.pendingDamageBs)}</strong></article>
                  </section>
                  <section className="bigcash-report-section">
                    <h4>Ítems con novedad</h4>
                    <div className="bigcash-table-wrap">
                      <table className="bigcash-report-table">
                        <thead><tr><th>Ítem</th><th>Novedad</th><th>Origen</th><th>Daño unit.</th><th>Falta unit.</th><th>Penalización</th><th>Liquidado</th><th>Pendiente</th><th>Observación</th></tr></thead>
                        <tbody>
                          {returnIssueDetailGroup.items.map((row) => (
                            <tr key={`detail-issue-${row.id}`}>
                              <td><strong>{row.itemName}</strong></td>
                              <td>{row.damagedQty > 0 ? `${row.damagedQty} dañado(s)` : ''}{row.damagedQty > 0 && row.missingQty > 0 ? ' / ' : ''}{row.missingQty > 0 ? `${row.missingQty} faltante(s)` : ''}</td>
                              <td>{getReturnIssueOwnerLabel(row.chargeOwner)}</td>
                              <td className="amount">{formatBs(row.damagedUnitChargeBs)}</td>
                              <td className="amount">{formatBs(row.missingUnitChargeBs)}</td>
                              <td className="amount">{formatBs(row.penaltyBs)}</td>
                              <td className="amount">{formatBs(row.settledDamageBs)}</td>
                              <td className="amount">{formatBs(row.pendingDamageBs)}</td>
                              <td>{row.note || 'Sin observación'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>
              </div>
              <footer className="bigcash-report-footer">
                {returnIssueDetailGroup.isLegacy && returnIssueDetailGroup.pendingDamageBs > 0.009 ? <button type="button" className="accounting-inline-action" onClick={() => { const group = returnIssueDetailGroup; setReturnIssueDetailGroup(null); openCollectAction({ ...group, pendingBs: group.pendingDamageBs, totalBs: group.penaltyBs, paidBs: group.settledDamageBs, guaranteeBs: toNumber(group.legacySource?.guaranteeHeldBs), penaltiesBs: group.penaltyBs, collectionTarget: 'damage', status: 'Daños / pérdidas' }); }}>Cobrar daños / pérdidas</button> : null}
                {returnIssueDetailGroup.isLegacy ? <button type="button" className="ghost-button" onClick={() => { const group = returnIssueDetailGroup; setReturnIssueDetailGroup(null); openLegacyEconomicEdit(group); }}>Editar</button> : null}
                <button type="button" className="primary-button" onClick={() => setReturnIssueDetailGroup(null)}>Cerrar</button>
              </footer>
            </section>
          </div>
        ) : null}
        {renderBigCashListModal()}
        {renderCashModals()}
      </section>
    );
  }

  if (isPettyView) {
    return (
      <section ref={pettyViewRef} className={`panel accounting-pettycash-view accounting-redesign ${isDigitalPetty ? 'is-digital-ledger' : ''}`}>
        <header className="accounting-bigcash-head pettycash-head">
          <div>
            <h2>{pettyLabel}</h2>
            <p>Control independiente de ingresos, egresos, gastos y adelantos. {isDigitalPetty ? 'Incluye cobros y devoluciones QR de contratos desde el 01/10/2026, en el banco del recibo. No duplica ingresos en Caja Grande.' : 'Operaciones exclusivamente en efectivo.'}</p>
            <span className="accounting-source-badge"><i />Fondo propio de {pettyLabel}</span>
          </div>
          <div className="accounting-overview-actions">
            <button type="button" className="accounting-overview-primary" onClick={() => openFundAction('in', 'PETTY_CASH')}>Ingreso de fondos</button>
            <button type="button" className="accounting-overview-secondary danger" onClick={() => openFundAction('out', 'PETTY_CASH')}>Egreso de fondos</button>
            <button type="button" className="accounting-overview-secondary" onClick={() => { setFundHistoryView('all'); setFundHistoryOpen(true); }}>Históricos</button>
            <label className="accounting-date-control petty-date-control">
              <input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
              <span className="date-icon"><MiniIcon kind="calendar" /></span>
            </label>
          </div>
        </header>

        {isDigitalPetty ? <div className="petty-digital-accounts" aria-label="Saldos por banco">{PETTY_DIGITAL_ACCOUNTS.map(account => <article className="petty-kpi-card" key={account}><small>{account}</small><strong>{formatBs(sumBy(postedMovements.filter(row => isPettyCash(row) && String(row.paymentAccount || '').toUpperCase() === account), row => row.amountBs))}</strong></article>)}</div> : null}

        {isDigitalPetty && postedMovements.some(row => row.digitalContractReflection && !PETTY_DIGITAL_ACCOUNTS.includes(String(row.paymentAccount || '').trim().toUpperCase())) ? <p className="status">Hay movimientos QR sin banco reconocido. Revisa su banco desde Económico para asignarlos correctamente.</p> : null}

        <section className="petty-kpi-grid petty-money-grid">
          <article className="petty-kpi-card balance petty-balance-primary">
            <div className="petty-card-title">
              <span className="petty-hero-icon green"><CashIcon kind="petty" /></span>
              <div>
                <strong>SALDO DISPONIBLE</strong>
                <h3 className="value-green">{formatBs(pettyCashBalanceBs)}</h3>
                <p>Dinero disponible actualmente</p>
              </div>
            </div>
            <div className="petty-money-context">
              <span><small>Saldo antes de esta fecha</small><b>{formatBs(pettyBalanceBeforeSelectedDateBs)}</b></span>
              <span><small>Variación del día</small><b className={selectedDayPettyNetBs >= 0 ? 'value-green' : 'value-orange'}>{selectedDayPettyNetBs >= 0 ? '+' : '-'} {formatBs(Math.abs(selectedDayPettyNetBs))}</b></span>
            </div>
          </article>

          <article className="petty-kpi-card petty-day-movement">
            <div className="petty-card-title">
              <span className="petty-hero-icon blue"><MiniIcon kind="calendar" /></span>
              <div>
                <strong>MOVIMIENTO DEL DÍA</strong>
                <h3 className={selectedDayPettyNetBs >= 0 ? 'value-blue' : 'value-orange'}>{selectedDayPettyNetBs >= 0 ? '+' : '-'} {formatBs(Math.abs(selectedDayPettyNetBs))}</h3>
                <p>{formatDate(selectedDate)}</p>
              </div>
            </div>
            <div className="petty-day-equation" aria-label="Calculo del saldo del día">
              <span><small>Saldo anterior</small><b>{formatBs(pettyBalanceBeforeSelectedDateBs)}</b></span>
              <i>+</i>
              <span><small>Recibido hoy</small><b className="value-blue">{formatBs(dayTransfersToPettyBs)}</b></span>
              <i>−</i>
              <span><small>Gastado hoy</small><b className="value-orange">{formatBs(dayPettyExpenseBs)}</b></span>
            </div>
            <div className="petty-day-closing">
              <small>Saldo al cierre de la fecha</small>
              <strong className={selectedDayPettyClosingBs >= 0 ? 'value-green' : 'value-orange'}>{formatBs(selectedDayPettyClosingBs)}</strong>
            </div>
          </article>

          <article className="petty-kpi-card expenses petty-history-money">
            <div className="petty-card-title">
              <span className="petty-hero-icon orange"><MiniIcon kind="chart" /></span>
              <div>
                <strong>ACUMULADO HASTA LA FECHA</strong>
                <h3 className="value-blue">{formatBs(pettyReceivedToDateBs)}</h3>
                <p>Ingresos propios de {pettyLabel}</p>
              </div>
            </div>
            <div className="petty-money-context">
              <span><small>Total utilizado</small><b className="value-orange">- {formatBs(pettySpentToDateBs)}</b></span>
              <span><small>Movimientos</small><b>{pettyIncomeCountToDate} ingresos · {pettyExpenseCountToDate} salidas</b></span>
            </div>
          </article>
        </section>

        <nav className="petty-workspace-tabs" aria-label="Secciones de Caja Chica">
          {[
            ['expenses', 'Movimientos', isDigitalPetty ? digitalLedger.rows.length : pettySectorPages.expenses.total],
            ['advances', 'Adelantos', pettySectorPages.advances.total],
            ['suppliers', 'Proveedores', pettySectorPages.suppliers.total],
            ['debts', 'Deudas', pettySectorPages.debts.total],
          ].map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className={pettyWorkspaceTab === id ? 'active' : ''}
              onClick={() => setPettyWorkspaceTab(id)}
            >
              <span>{label}</span><b>{count}</b>
            </button>
          ))}
        </nav>

        <section className="petty-main-grid">
          <article className="bigcash-card petty-expenses-card" hidden={pettyWorkspaceTab !== 'expenses'}>
            <header className="petty-table-head">
              <h3>MOVIMIENTOS DE {pettyLabel.toUpperCase()}</h3>
              <div className="petty-action-pair">
                <button
                  type="button"
                  className="petty-secondary-button small"
                  onClick={() => openCashAction('debt', { category: 'deuda_por_pagar', debtKind: 'payable', debtDate: selectedDate })}
                >
                  + Registrar deuda
                </button>
                <button
                  type="button"
                  className="petty-primary-button small"
                  onClick={() => openCashAction('advance', {
                    category: 'adelanto_personal',
                    paymentMethod: 'efectivo',
                    requestDate: selectedDate,
                    description: 'Adelanto de sueldo',
                  })}
                  disabled={pettyCashBalanceBs <= 0}
                >
                  + Adelanto
                </button>
                <div className="petty-floating-actions">
                  <button type="button" className="petty-primary-button small petty-floating-history" onClick={() => openPettyHistory('all')}>Ver historial completo</button>
                <button
                  type="button"
                  className="petty-primary-button small petty-floating-expense"
                  onClick={() => openCashAction('expense', { category: 'compras' })}
                  disabled={pettyCashBalanceBs <= 0}
                >
                  + Registrar gasto
                </button>
                </div>
              </div>
            </header>
            {renderPettyReportBar('expenses')}
            {isDigitalPetty ? <nav className="digital-bank-tabs" aria-label="Seleccionar banco">
              {['all', ...PETTY_DIGITAL_ACCOUNTS, ...Object.keys(digitalLedger.balances).filter(bank => !PETTY_DIGITAL_ACCOUNTS.includes(bank))].map(bank => <button key={bank} type="button" aria-pressed={digitalBank === bank} onClick={() => setDigitalBank(bank)}><strong>{bank === 'all' ? 'Todos los bancos' : bank}</strong><small>{formatBs(bank === 'all' ? digitalLedger.totalBs : digitalLedger.balances[bank] || 0)}</small></button>)}
            </nav> : null}

            <div className="petty-toolbar">
              <label>
                <select aria-label="Filtrar por categoría" value={pettyCashTypeFilter} onChange={(event) => setPettyCashTypeFilter(event.target.value)}>
                  <option value="all">Todos los tipos</option>
                  {pettyExpenseCategories.map((category) => (
                    <option key={category.id} value={category.className}>{category.label}</option>
                  ))}
                  <option value="supplier">Proveedor</option>
                  <option value="other">Varios</option>
                </select>
              </label>
              <label className="petty-search">
                <input
                  value={pettyCashQuery}
                  onChange={(event) => setPettyCashQuery(event.target.value)}
                  placeholder="Buscar palabras, persona, concepto o comprobante..."
                />
                <MiniIcon kind="search" />
              </label>
            </div>

            {isDigitalPetty ? <DigitalCashTable ledger={digitalLedger} bank={digitalBank} formatBs={formatBs} formatDateTime={formatDateTime} renderActions={renderReceiptActions} /> : <>
            <div className="bigcash-table-wrap petty-table-wrap">
              <table className="accounting-table petty-table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Concepto</th>
                    <th>Proveedor / Destino</th>
                    <th>Comprobante / Registrado por</th>
                    <th>Método / Cuenta</th>
                    <th>Ingresos</th>
                    <th>Egresos</th>
                    <th>{isDigitalPetty ? 'Fondo digital' : 'Fondo efectivo'}</th>
                    <th>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {pettyOpeningBalance ? <tr className="petty-opening-balance">
                    <th colSpan={7}>Saldo anterior<small>Fondo disponible antes del primer movimiento mostrado. No es un ingreso.</small></th>
                    <td className="petty-fund-cell"><strong>{formatBs(isDigitalPetty ? pettyOpeningBalance.digitalBs : pettyOpeningBalance.cashBs)}</strong></td>
                    <td />
                  </tr> : null}
                  {pagedPettyExpenseRows.map((movement, index) => {
                    const category = getPettyExpenseCategory(movement);
                    const registeredBy = getCashMovementRegistrant(movement);
                    const hasTransportExpense = toNumber(movement?.transportExpenseBs) > 0
                      || String(movement?.accountingTag ?? '') === 'transport_expense'
                      || (
                        Boolean(movement?.linkedRentalId || movement?.linkedOrderCode || movement?.linkedContractId)
                        && ['movilidad', 'transporte'].includes(String(movement?.category ?? '').toLowerCase())
                      );
                    return (
                      <tr
                        key={movement.id}
                        ref={index === Math.max(0, pagedPettyExpenseRows.length - 10) ? pettyPrefetchRef : undefined}
                        className={isVoidedCashMovement(movement) || isDeletedCashMovement(movement) ? 'cash-row-voided' : ''}
                        title={isDeletedCashMovement(movement) ? `Eliminado: ${movement.deletionReason || 'sin motivo'}` : undefined}
                      >
                        <td>
                          <strong>{formatDate(movement.createdAt)}</strong>
                          <small>{getLongHourLabel(movement.createdAt)}</small>
                          {movement.cashLedgerSequence ? <small>Caja #{movement.cashLedgerSequence}</small> : null}
                        </td>
                        <td>
                          <strong>{movement.description}</strong>
                          <small><span className={`petty-category ${category.className}`}>{category.label}</span></small>
                          {hasTransportExpense ? (
                            <small className="cash-linked-reference">
                              Transporte ligado a {getMovementReference(movement)}
                            </small>
                          ) : null}
                        </td>
                        <td>{getCashMovementBeneficiary(movement) || '-'}</td>
                        <td><strong>{movement.receipt || movement.receiptCode || '—'}</strong><small>{registeredBy}</small>{movement.receiptAttachment?.url ? <a href={movement.receiptAttachment.url} target="_blank" rel="noopener noreferrer">Ver comprobante</a> : null}</td>
                        <td className="petty-flow-method"><span className="petty-method-badge">{getPaymentMethodLabel({ ...movement, paymentMethod: movement.paymentMethod || 'efectivo' })}</span></td>
                        <td className="petty-flow-money value-green">{movement.amountBs > 0 ? <span className="petty-amount-badge is-income">+ {formatBs(movement.amountBs)}</span> : <span className="petty-empty-amount">—</span>}</td>
                        <td className="petty-flow-money value-orange">{movement.amountBs < 0 ? <span className="petty-amount-badge is-expense">− {formatBs(Math.abs(movement.amountBs))}</span> : <span className="petty-empty-amount">—</span>}</td>
                        <td className="petty-fund-cell">{renderPettyFlowFund(movement, isDigitalPetty ? 'digital' : 'cash')}</td>
                        <td>{renderReceiptActions(movement)}</td>
                      </tr>
                    );
                  })}
                  {!pettySectorPages.expenses.loading && pagedPettyExpenseRows.length === 0 ? <tr><td colSpan={9}><p className="status">Sin movimientos registrados.</p></td></tr> : null}
                  {pettySectorPages.expenses.loading && pagedPettyExpenseRows.length === 0 ? <tr><td colSpan={10}><p className="status">Cargando gastos...</p></td></tr> : null}
                </tbody>
              </table>
            </div>

            </>}

            {pettySectorPages.expenses.error ? <p className="status error">{pettySectorPages.expenses.error}</p> : null}
            {!isDigitalPetty && pettySectorPages.expenses.hasMore ? (
              <div className="petty-progressive-status" role="status">
                {pettySectorPages.expenses.loading ? 'Cargando más movimientos…' : pettySectorPages.expenses.error ? <button type="button" onClick={() => loadPettySector('expenses', { append: true, offset: pagedPettyExpenseRows.length, filters: { ...pettyWorkspaceRanges.expenses, category: pettyCashTypeFilter, query: pettyCashQuery } })}>Reintentar carga</button> : 'Los siguientes movimientos se cargarán al bajar.'}
              </div>
            ) : null}

          </article>

          <article className="bigcash-card petty-advances-card" hidden={pettyWorkspaceTab !== 'advances'}>
            <header className="petty-table-head">
              <div>
                <h3>ADELANTOS AL PERSONAL</h3>
                <p>Salida directa de Caja Chica con recibo y firmas del trabajador.</p>
              </div>
              <div className="petty-action-pair">
                <span className="petty-advance-total">Hoy: {formatBs(selectedDayAdvanceBs)}</span>
                <button
                  type="button"
                  className="petty-primary-button small"
                  onClick={() => openCashAction('advance', {
                    category: 'adelanto_personal',
                    paymentMethod: 'efectivo',
                    requestDate: selectedDate,
                    description: 'Adelanto de sueldo',
                  })}
                  disabled={pettyCashBalanceBs <= 0}
                >
                  + Nuevo adelanto
                </button>
              </div>
            </header>
            {renderPettyReportBar('advances')}
            <div className="bigcash-table-wrap petty-table-wrap">
              <table className="accounting-table petty-table petty-advances-table">
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Trabajador</th>
                    <th>CI</th>
                    <th>Monto</th>
                    <th>Registrado por</th>
                    <th>Recibo</th><th>Fondo</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedPersonnelAdvanceRows.map((movement) => {
                    const ci = String(movement.receipt ?? '').replace(/^CI\s*/i, '').trim() || '-';
                    const requestMatch = String(movement.notes ?? '').match(/Fecha de solicitud:\s*([^|]+)/i);
                    return (
                      <tr key={movement.id}>
                        <td>
                          <strong>{formatDate(movement.createdAt)}</strong>
                          <small>{requestMatch?.[1]?.trim() ? `Solicitud ${requestMatch[1].trim()}` : getLongHourLabel(movement.createdAt)}</small>
                        </td>
                        <td>
                          <strong>{movement.responsible || movement.description?.replace(/^Adelanto de sueldo\s*-\s*/i, '') || '-'}</strong>
                          <small>{movement.description}</small>
                        </td>
                        <td>{ci}</td>
                        <td><strong className="value-orange">- {formatBs(Math.abs(toNumber(movement.amountBs)))}</strong></td>
                        <td>{getPersonnelAdvanceRegisteredBy(movement)}</td>
                        <td>{renderReceiptActions(movement)}</td><td className="petty-fund-cell">{renderPettyFund(movement)}</td>
                      </tr>
                    );
                  })}
                  {!pettySectorPages.advances.loading && pagedPersonnelAdvanceRows.length === 0 ? (
                    <tr><td colSpan={7}><p className="status">Sin adelantos registrados todavia.</p></td></tr>
                  ) : null}
                  {pettySectorPages.advances.loading && pagedPersonnelAdvanceRows.length === 0 ? <tr><td colSpan={7}><p className="status">Cargando adelantos...</p></td></tr> : null}
                </tbody>
              </table>
            </div>
            {pettySectorPages.advances.error ? <p className="status error">{pettySectorPages.advances.error}</p> : null}
            {pettySectorPages.advances.hasMore ? (
              <button type="button" className="section-link blue" disabled={pettySectorPages.advances.loading} onClick={() => loadPettySector('advances', { append: true, offset: pagedPersonnelAdvanceRows.length })}>Ver 80 más</button>
            ) : null}
          </article>

          <article className="bigcash-card petty-supplier-loans-card" hidden={pettyWorkspaceTab !== 'suppliers'}>
            <header className="petty-table-head">
              <div>
                <h3>PRESTAMOS DE PROVEEDORES</h3>
                <p>Faltantes cubiertos por proveedor y pagos pendientes desde Caja Chica.</p>
              </div>
              <div className="petty-action-pair">
                <span className="petty-advance-total">Pendiente: {formatBs(sumBy(pendingSupplierLoanRows, (loan) => loan.totalBs))}</span>
                <button
                  type="button"
                  className="petty-primary-button small"
                  onClick={() => {
                    const loan = pendingSupplierLoanRows[0];
                    openCashAction('supplierLoan', {
                      supplierLoanId: loan?.id ?? '',
                      amountBs: loan ? String(Number(loan.totalBs ?? 0)) : '',
                      description: loan ? `Pago proveedor ${loan.supplierName} - ${loan.loanCode}` : '',
                      responsible: loan?.supplierName ?? currentUserName,
                      receipt: loan?.loanCode ?? '',
                      category: 'pago_proveedor',
                      notes: loan ? `Contrato ${loan.reference} | ${loan.itemSummary || 'Items de proveedor'}` : '',
                    });
                  }}
                  disabled={pendingSupplierLoanRows.length === 0 || pettyCashBalanceBs <= 0}
                >
                  Pagar proveedor
                </button>
              </div>
            </header>
            {renderPettyReportBar('suppliers')}
            <div className="bigcash-table-wrap petty-table-wrap">
              <table className="accounting-table petty-table petty-supplier-loans-table">
                <thead>
                  <tr>
                    <th>Prestamo</th>
                    <th>Proveedor</th>
                    <th>Contrato</th>
                    <th>Cliente</th>
                    <th>Items</th>
                    <th>Costo</th>
                    <th>Estado</th>
                    <th /><th>Fondo</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedSupplierLoanRows.map((loan) => (
                    <tr key={loan.id}>
                      <td>
                        <strong>{loan.loanCode}</strong>
                        <small>{formatDate(loan.requestDate)}</small>
                      </td>
                      <td>{loan.supplierName}</td>
                      <td>
                        {loan.linkedContractId || (loan.reference && loan.reference !== '-') ? (
                          <button type="button" className="supplier-contract-link" onClick={() => openSupplierLinkedContract(loan)}>{loan.reference}</button>
                        ) : <strong>-</strong>}
                        <small>{loan.sourceOrderCode || loan.eventName || '-'}</small>
                      </td>
                      <td><strong>{loan.customerName || '-'}</strong></td>
                      <td>
                        <strong>{loan.items.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0)} u.</strong>
                        <small>{loan.itemSummary || 'Sin detalle de items'}</small>
                      </td>
                      <td>{loan.totalBs > 0 ? <strong className={loan.isPaid ? 'value-green' : 'value-orange'}>{formatBs(loan.totalBs)}</strong> : <span className="supplier-cost-missing">Sin costo registrado</span>}</td>
                      <td><span className={`petty-debt-status ${loan.isPaid ? 'paid' : 'pending'}`}>{loan.isPaid ? 'Liquidado' : 'Pendiente'}</span></td>
                      <td>
                        {!loan.isPaid ? (
                          <button
                            type="button"
                            className="cash-receipt-button"
                            onClick={() => openCashAction('supplierLoan', {
                              supplierLoanId: loan.id,
                              amountBs: String(Number(loan.totalBs ?? 0)),
                              description: `Pago proveedor ${loan.supplierName} - ${loan.loanCode}`,
                              responsible: loan.supplierName,
                              receipt: loan.loanCode,
                              category: 'pago_proveedor',
                              notes: `Contrato ${loan.reference} | ${loan.itemSummary || 'Items de proveedor'}`,
                            })}
                            disabled={pettyCashBalanceBs <= 0}
                          >
                            Pagar
                          </button>
                        ) : <span className="cash-receipt-muted">Pagado</span>}
                      </td>
                      <td className="petty-fund-cell">{renderPettyFund(loan)}</td>
                    </tr>
                  ))}
                  {!pettySectorPages.suppliers.loading && pagedSupplierLoanRows.length === 0 ? (
                    <tr><td colSpan={9}><p className="status">Sin prestamos de proveedores registrados.</p></td></tr>
                  ) : null}
                  {pettySectorPages.suppliers.loading && pagedSupplierLoanRows.length === 0 ? <tr><td colSpan={9}><p className="status">Cargando proveedores...</p></td></tr> : null}
                </tbody>
              </table>
            </div>
            {pettySectorPages.suppliers.error ? <p className="status error">{pettySectorPages.suppliers.error}</p> : null}
            {pettySectorPages.suppliers.hasMore ? (
              <button type="button" className="section-link blue" disabled={pettySectorPages.suppliers.loading} onClick={() => loadPettySector('suppliers', { append: true, offset: pagedSupplierLoanRows.length })}>Ver 80 más</button>
            ) : null}
          </article>

          <article className="bigcash-card petty-debts-card" hidden={pettyWorkspaceTab !== 'debts'}>
            <header className="petty-table-head">
              <div>
                <h3>DEUDAS REGISTRADAS</h3>
                <p>Separa deudas por pagar y gastos ya salidos que debe reembolsar Sra. Lia.</p>
              </div>
              <button
                type="button"
                className="petty-secondary-button small"
                onClick={() => openCashAction('payDebt', {
                  debtId: pendingCashDebts[0]?.id ?? '',
                  amountBs: pendingCashDebts[0] ? String(Number(pendingCashDebts[0].balanceBs ?? 0)) : '',
                  description: pendingCashDebts[0]?.description ?? '',
                  responsible: pendingCashDebts[0]?.personName ?? currentUserName,
                  category: 'deuda_por_pagar',
                })}
                disabled={pendingCashDebts.length === 0 || pettyCashBalanceBs <= 0}
              >
                Pagar deuda
              </button>
            </header>
            {renderPettyReportBar('debts')}
            <div className="bigcash-table-wrap petty-table-wrap">
              <table className="accounting-table petty-table petty-debt-table">
                <thead>
                  <tr>
                    <th>Código</th>
                    <th>Fecha</th>
                    <th>Tipo</th>
                    <th>Detalle / a quién</th>
                    <th>Monto</th>
                    <th>Pagado</th>
                    <th>Saldo</th>
                    <th>Estado</th>
                    <th /><th>Fondo</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedCashDebts.map((debt) => {
                    const balance = Number(debt.balanceBs ?? debt.amountBs ?? 0);
                    const isPaid = balance <= 0;
                    const debtKind = normalizeCashDebtKind(debt.debtKind ?? debt.kind ?? debt.category);
                    const debtMeta = getCashDebtMeta(debt);
                    const canPayDebt = debtKind === 'payable' && !isPaid;
                    return (
                      <tr key={debt.id}>
                        <td><strong>{debt.code}</strong></td>
                        <td>{formatDate(debt.debtDate ?? debt.createdAt)}</td>
                        <td><span className={`petty-debt-type ${debtMeta.className}`}>{debtMeta.shortLabel}</span></td>
                        <td>
                          <strong>{debt.description}</strong>
                          <small>
                            {debt.personName || 'Sin responsable'}
                            {debt.dueDate ? ` | vence ${formatDate(debt.dueDate)}` : ''}
                            {debt.sourceMovementReceipt ? ` | recibo ${debt.sourceMovementReceipt}` : ''}
                          </small>
                        </td>
                        <td>{formatBs(debt.amountBs)}</td>
                        <td>{formatBs(debt.paidBs)}</td>
                        <td><strong className={isPaid ? 'value-green' : 'value-orange'}>{formatBs(balance)}</strong></td>
                        <td><span className={`petty-debt-status ${isPaid ? 'paid' : 'pending'}`}>{isPaid ? 'Pagada' : debt.status === 'parcial' ? 'Parcial' : 'Pendiente'}</span></td>
                        <td>
                          <div className="petty-debt-actions">
                            {canPayDebt ? (
                              <button
                                type="button"
                                className="cash-receipt-button"
                                onClick={() => openCashAction('payDebt', {
                                  debtId: debt.id,
                                  amountBs: String(balance),
                                  description: debt.description,
                                  responsible: debt.personName || currentUserName,
                                  category: 'deuda_por_pagar',
                                })}
                                disabled={pettyCashBalanceBs <= 0}
                              >
                                Pagar
                              </button>
                            ) : <span className="cash-receipt-muted">{isPaid ? 'Cerrada' : 'Por cobrar'}</span>}
                            {canManageCash ? (
                              <div className="petty-debt-menu">
                                <button
                                  type="button"
                                  className="petty-debt-menu-button"
                                  aria-label={`Opciones de ${debt.code}`}
                                  onClick={() => setDebtActionMenuId((current) => current === debt.id ? '' : debt.id)}
                                >
                                  ⋮
                                </button>
                                {debtActionMenuId === debt.id ? (
                                  <div className="petty-debt-menu-popover">
                                    <button type="button" onClick={() => handleDeleteCashDebt(debt)}>Eliminar</button>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </td>
                        <td className="petty-fund-cell">{renderPettyFund(debt)}</td>
                      </tr>
                    );
                  })}
                  {!pettySectorPages.debts.loading && pagedCashDebts.length === 0 ? <tr><td colSpan={10}><p className="status">Sin deudas registradas.</p></td></tr> : null}
                  {pettySectorPages.debts.loading && pagedCashDebts.length === 0 ? <tr><td colSpan={10}><p className="status">Cargando deudas...</p></td></tr> : null}
                </tbody>
              </table>
            </div>
            {pettySectorPages.debts.error ? <p className="status error">{pettySectorPages.debts.error}</p> : null}
            {pettySectorPages.debts.hasMore ? (
              <button type="button" className="section-link blue" disabled={pettySectorPages.debts.loading} onClick={() => loadPettySector('debts', { append: true, offset: pagedCashDebts.length })}>Ver 80 más</button>
            ) : null}
          </article>

          <aside className="petty-side">
            <article className="petty-side-card petty-repositions">
              <h3>ÚLTIMOS INGRESOS DE {pettyLabel.toUpperCase()}</h3>
              <div className="petty-reposition-list">
                {pettyTransfersRows.slice(0, 4).map((movement) => (
                  <div key={movement.id}>
                    <span>{formatDate(movement.createdAt)}</span>
                    <strong>Ingreso de fondos</strong>
                    <b>{formatBs(Math.abs(movement.amountBs))}</b>
                  </div>
                ))}
                {pettyTransfersRows.length === 0 ? <p className="status">Sin ingresos registrados.</p> : null}
              </div>
              <button type="button" className="section-link blue" onClick={() => openPettyHistory('reposition')}>Ver todas</button>
            </article>
          </aside>
        </section>
        {renderFundHistoryModal()}
        {renderFundActionModal()}
        {renderCashModals()}
      </section>
    );
  }

  return (
    <section className="panel accounting-overview-only accounting-redesign">
      <header className="accounting-overview-head">
        <div>
          <h2>Contabilidad</h2>
          <p>Vista consolidada del dinero generado en Órdenes y administrado entre ambas cajas.</p>
          <span className="accounting-source-badge"><i />Datos vivos de contratos, recibos y cajas</span>
        </div>
        <div className="accounting-overview-actions">
          <label className="accounting-date-control">
            <input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
            <span className="date-icon"><MiniIcon kind="calendar" /></span>
          </label>
          <button type="button" className="accounting-overview-primary" onClick={() => openCashAction('income', { category: 'ingreso_manual' })}>
            <span>+ Registrar ingreso</span>
            <span className="divider" />
            <MiniIcon kind="chevron" />
          </button>
        </div>
      </header>

      <section className="accounting-overview-topcards">
        <article className="box big">
          <div className="title-row">
            <span className="icon-wrap big"><CashIcon kind="safe" /></span>
            <div>
              <strong>CAJA GRANDE</strong>
              <small>Saldo disponible</small>
            </div>
            <small className="pill">Solo recibe</small>
          </div>
          <h3 className="value-green">{formatBs(bigCashBalanceBs)}</h3>
          <div className="meta-row">
            <span>Ingresos del dia <b>{formatBs(dayBigIncomeBs)}</b></span>
            <span>Retiros a caja chica (hoy) <b>{formatBs(dayTransfersToPettyBs)}</b></span>
            <span>Garantias retenidas <b>{formatBs(guaranteesHeldBs)}</b></span>
          </div>
        </article>
        <article className="box summary">
          <div className="title-row">
            <span className="icon-wrap summary"><CashIcon kind="summary" /></span>
            <div>
              <strong>RESUMEN DEL DIA</strong>
            </div>
          </div>
          <div className="list">
            <div><span>Ingresos (Caja Grande)</span><b className="value-green">{formatBs(dayBigIncomeBs)}</b></div>
            <div><span>Garantias recibidas</span><b className="value-blue">{formatBs(dayGuaranteeIncomeBs)}</b></div>
            <div><span>Retiros a Caja Chica</span><b className="value-orange">{formatBs(dayTransfersToPettyBs)}</b></div>
            <div><span>Gastos Caja Chica</span><b className="value-orange">{formatBs(dayPettyExpenseBs)}</b></div>
            <div><span>Saldo Caja Chica actual</span><b className="value-blue">{formatBs(pettyCashBalanceBs)}</b></div>
            <div><span>Pendiente por cobrar</span><b className="value-orange">{formatBs(pendingReceivableBs)}</b></div>
          </div>
        </article>
        <article className="box petty">
          <div className="title-row">
            <span className="icon-wrap petty"><CashIcon kind="petty" /></span>
            <div>
              <strong>CAJA CHICA (Hoy)</strong>
              <small>Saldo disponible</small>
            </div>
          </div>
          <h3 className="value-blue">{formatBs(pettyCashBalanceBs)}</h3>
          <div className="meta-row">
            <span>Apertura del dia <b>{formatBs(dayPettyOpeningBs)}</b></span>
            <span>Gastos del dia <b>{formatBs(dayPettyExpenseBs)}</b></span>
          </div>
        </article>
      </section>

      <section className="accounting-overview-flow">
        <header>
          <span className="icon-wrap flow"><CashIcon kind="flow" /></span>
          <strong>FLUJO ENTRE CAJAS</strong>
        </header>
        <article className="flow-card flow-card-big">
          <span className="icon-wrap big"><CashIcon kind="safe" /></span>
          <div>
            <strong>CAJA GRANDE</strong>
            <span>Solo recibe ingresos</span>
          </div>
        </article>
        <div className="flow-lines" aria-hidden="true">
          <span className="line income"><b>Recibe todos los ingresos</b></span>
          <span className="line out"><b>Retiros para caja chica</b></span>
        </div>
        <article className="flow-card flow-card-petty">
          <span className="icon-wrap petty"><CashIcon kind="petty" /></span>
          <div>
            <strong>CAJA CHICA (Diaria)</strong>
            <span>Se apertura cada dia<br />Para gastos menores</span>
          </div>
        </article>
        <aside>
          <strong>Importante</strong>
          <p>Caja Chica se repone desde Caja Grande segun sea necesario.</p>
        </aside>
      </section>

      <section className="accounting-overview-tables">
        <article className="table-box">
          <header>
            <h4><span className="table-title-icon green"><CashIcon kind="table" /></span>ULTIMOS INGRESOS (CAJA GRANDE)</h4>
          </header>
          <table className="accounting-table">
            <thead><tr><th>Fecha</th><th>Concepto</th><th>Referencia</th><th>Monto</th><th>Usuario</th></tr></thead>
            <tbody>
              {bigCashIncomeRows.slice(0, visibleRows.incomes).map((movement) => (
                <tr key={movement.id}>
                  <td>{formatDate(movement.createdAt)}</td>
                  <td>{movement.description}</td>
                  <td>{getMovementReference(movement)}</td>
                  <td className="amount">{formatBs(movement.amountBs)}</td>
                  <td>{getCashMovementBeneficiary(movement) || '-'}</td>
                </tr>
              ))}
              {bigCashIncomeRows.length === 0 ? <tr><td colSpan={5}><p className="status">Sin ingresos registrados.</p></td></tr> : null}
            </tbody>
          </table>
          <button
            type="button"
            className="section-link green"
            onClick={() => setVisibleRows((current) => ({ ...current, incomes: current.incomes >= bigCashIncomeRows.length ? 5 : current.incomes + 5 }))}
          >
            {visibleRows.incomes > 5 && visibleRows.incomes >= bigCashIncomeRows.length ? 'Ver menos' : 'Ver todos los ingresos'}
          </button>
        </article>

        <article className="table-box">
          <header>
            <h4><span className="table-title-icon orange"><CashIcon kind="table" /></span>MOVIMIENTOS A CAJA CHICA (DESDE CAJA GRANDE)</h4>
          </header>
          <table className="accounting-table">
            <thead><tr><th>Fecha</th><th>Concepto</th><th>Monto</th><th>Usuario</th></tr></thead>
            <tbody>
              {pettyTransfersRows.slice(0, visibleRows.transfers).map((movement) => (
                <tr key={movement.id}>
                  <td>{formatDate(movement.createdAt)}</td>
                  <td>{movement.description}</td>
                  <td className="negative amount">{formatBs(Math.abs(movement.amountBs))}</td>
                  <td>{getCashMovementBeneficiary(movement) || '-'}</td>
                </tr>
              ))}
              {pettyTransfersRows.length === 0 ? <tr><td colSpan={4}><p className="status">Sin movimientos registrados.</p></td></tr> : null}
            </tbody>
          </table>
          <button
            type="button"
            className="section-link orange"
            onClick={() => setVisibleRows((current) => ({ ...current, transfers: current.transfers >= pettyTransfersRows.length ? 5 : current.transfers + 5 }))}
          >
            {visibleRows.transfers > 5 && visibleRows.transfers >= pettyTransfersRows.length ? 'Ver menos' : 'Ver todos los movimientos'}
          </button>
        </article>

        <article className="table-box">
          <header>
            <h4><span className="table-title-icon blue"><CashIcon kind="table" /></span>GASTOS CAJA CHICA (HOY)</h4>
          </header>
          <table className="accounting-table">
            <thead><tr><th>Hora</th><th>Concepto</th><th>Monto</th><th>Usuario</th></tr></thead>
            <tbody>
              {dayPettyExpensesRows.slice(0, visibleRows.expenses).map((movement) => (
                <tr key={movement.id}>
                  <td>{getHourLabel(movement.createdAt)}</td>
                  <td>{movement.description}</td>
                  <td className="negative amount">{formatBs(Math.abs(movement.amountBs))}</td>
                  <td>{getCashMovementBeneficiary(movement) || '-'}</td>
                </tr>
              ))}
              {dayPettyExpensesRows.length === 0 ? <tr><td colSpan={4}><p className="status">Sin gastos registrados.</p></td></tr> : null}
            </tbody>
          </table>
          <button
            type="button"
            className="section-link blue"
            onClick={() => setVisibleRows((current) => ({ ...current, expenses: current.expenses >= dayPettyExpensesRows.length ? 5 : current.expenses + 5 }))}
          >
            {visibleRows.expenses > 5 && visibleRows.expenses >= dayPettyExpensesRows.length ? 'Ver menos' : 'Ver todos los gastos'}
          </button>
        </article>
      </section>

      <section className="accounting-pending-list">
        {pendingReceivableRows.slice(0, 4).map((row) => (
          <article key={row.id} className="accounting-pending-card is-receivable">
            <div className="accounting-pending-head">
              <div>
                <strong>{row.customerName}</strong>
                <small>{row.orderCode} {row.contractCode ? `| ${row.contractCode}` : ''}</small>
              </div>
              <span className="accounting-pending-status">{row.status}</span>
            </div>
            <div className="accounting-pending-money">
              <span><small>Por cobrar</small><strong>{formatBs(row.pendingBs)}</strong></span>
              <span><small>Garantia</small><strong>{formatBs(row.guaranteeBs)}</strong></span>
              <span className="highlight"><small>Danos/perdidas</small><strong>{formatBs(row.penaltiesBs)}</strong></span>
            </div>
            <div className="accounting-pending-footer">
              <span>Cobro pendiente para Caja Grande.</span>
              <button type="button" className="accounting-collect-button" onClick={() => openCollectAction(row)}>Registrar cobro</button>
            </div>
          </article>
        ))}
      </section>

      <section className="accounting-overview-bottom">
        <article className="summary-card">
          <h4><span className="table-title-icon green"><CashIcon kind="table" /></span>RESUMEN CONTABLE DEL DIA</h4>
          <div className="accounting-daily-balance">
            <div className="balance-group big-cash">
              <span>
                <small>Saldo inicial</small>
                <em>Caja Grande</em>
                <b>{formatBs(bigCashBalanceBs - dayBigIncomeBs + dayTransfersToPettyBs)}</b>
              </span>
              <i>+</i>
              <span>
                <small>Ingresos del dia</small>
                <b className="value-green">{formatBs(dayBigIncomeBs)}</b>
              </span>
              <i>-</i>
              <span>
                <small>Retiros a Caja Chica</small>
                <b className="value-orange">{formatBs(dayTransfersToPettyBs)}</b>
              </span>
              <i>=</i>
              <span>
                <small>Saldo actual</small>
                <em>Caja Grande</em>
                <b>{formatBs(bigCashBalanceBs)}</b>
              </span>
            </div>
            <div className="balance-group petty-cash">
              <span>
                <small>Caja Chica</small>
                <em>Apertura del dia</em>
                <b className="value-blue">{formatBs(dayPettyOpeningBs)}</b>
              </span>
              <i>-</i>
              <span>
                <small>Gastos del dia</small>
                <b className="value-blue">{formatBs(dayPettyExpenseBs)}</b>
              </span>
              <i>=</i>
              <span className="petty-balance">
                <small>Saldo actual</small>
                <em>Caja Chica</em>
                <b>{formatBs(pettyCashBalanceBs)}</b>
              </span>
            </div>
          </div>
        </article>

        <article className="quick-reports">
          <h4>REPORTES RAPIDOS</h4>
          <ul>
            {quickReportLinks.map((label) => (
              <li key={label}>
                <button type="button" className="report-link" onClick={() => handleQuickReport(label)}>
                  <MiniIcon kind="report" />{label}
                </button>
              </li>
            ))}
          </ul>
        </article>
      </section>

      <footer className="accounting-overview-footnote">
        <small>Fecha de referencia: {formatDateTime(`${selectedDate}T12:00:00`)}</small>
      </footer>
      {renderCashModals()}
    </section>
  );
}

export default AccountingSection;
