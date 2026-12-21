import { buildContractBookTicket } from '../../src/utils/contractBookTicket.js';
import { createAttendanceVisibility } from '../../src/utils/attendanceVisibility.js';
import { prepareAllAttendanceSlips, renderAttendanceSlipBatch } from '../services/attendanceSlipBatchGeneration.js';
import { buildAttendanceSlipsPrint } from '../services/attendanceSlipPrint.js';
import { buildAttendanceBasicReport, buildAttendanceBasicReportHtml } from '../../src/utils/attendanceBasicReport.js';
import { validateSlipPrintPeriod } from '../../src/utils/attendanceSlipBatch.js';
import { listAttendanceSlips, readAttendanceSlip } from '../storage/attendanceSlipStore.js';
import { buildWorkedHoursRegister, buildWorkedHoursRegisterHtml } from '../../src/utils/workedHoursRegister.js';
import { saveAttendanceSlip, reserveSlipNumber } from '../storage/attendanceSlipStore.js';
import { canManageAttendance } from '../../src/utils/attendanceManagement.js';
import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getStateSnapshot, getAttendanceStateSnapshot } from '../storage/fileStateStore.js';
import { recoverInventoryDocumentRental } from '../services/inventoryDocumentContext.js';
import {
  renderHtmlDocumentToPdf,
  readCachedDocumentPdf,
} from '../storage/documentPdfRenderer.js';
import { hasValidPublicQuoteAccess } from '../security/publicQuoteAccess.js';
import { buildItemLoanDocumentHtml } from '../../src/utils/itemLoanDocument.js';
import { buildContractBookWorkbook } from '../../src/utils/contractBookWorkbook.js';
import {
  buildContractDocumentHtml,
  buildWeeklyInventoryHtml,
} from '../../src/services/webBridge.js';

const router = Router();
const internalKey = String(process.env.APP_INTERNAL_KEY ?? '').trim();
const maxDocumentHtmlBytes = Number(
  process.env.DOCUMENT_HTML_MAX_BYTES ?? 4 * 1024 * 1024,
);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');
const contractLogoPath = path.join(
  projectRoot,
  'public',
  'imagenes',
  'logo_el_copetin_redisenado.png',
);
let contractLogoDataUrlPromise = null;
const DOCUMENT_ACCESS_TOKEN_TTL_MS = 2 * 60 * 1000;
const documentAccessSecret = internalKey || String(
  process.env.DOCUMENT_ACCESS_SECRET
    ?? process.env.SESSION_SECRET
    ?? 'copetin-document-access',
).trim();

const signDocumentAccessPayload = (payload) => createHmac('sha256', documentAccessSecret)
  .update(payload)
  .digest('base64url');

const createDocumentAccessToken = ({ kind, identifier, ttlMs = DOCUMENT_ACCESS_TOKEN_TTL_MS }) => {
  const expiresAt = Date.now() + ttlMs;
  const payload = [
    String(kind ?? '').trim(),
    String(identifier ?? '').trim(),
    String(expiresAt),
  ].join(':');
  return `${expiresAt}.${signDocumentAccessPayload(payload)}`;
};

const hasValidDocumentAccessToken = ({ token, kind, identifier }) => {
  const rawToken = String(token ?? '').trim();
  const separatorIndex = rawToken.indexOf('.');
  if (separatorIndex <= 0) return false;

  const expiresAtRaw = rawToken.slice(0, separatorIndex);
  const providedSignature = rawToken.slice(separatorIndex + 1);
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() || !providedSignature) {
    return false;
  }

  const payload = [
    String(kind ?? '').trim(),
    String(identifier ?? '').trim(),
    String(expiresAt),
  ].join(':');
  const expectedSignature = signDocumentAccessPayload(payload);

  try {
    const providedBuffer = Buffer.from(providedSignature);
    const expectedBuffer = Buffer.from(expectedSignature);
    return providedBuffer.length === expectedBuffer.length
      && timingSafeEqual(providedBuffer, expectedBuffer);
  } catch {
    return false;
  }
};


const getContractLogoDataUrl = async () => {
  if (!contractLogoDataUrlPromise) {
    contractLogoDataUrlPromise = fs.readFile(contractLogoPath)
      .then((buffer) => `data:image/png;base64,${buffer.toString('base64')}`)
      .catch((error) => {
        contractLogoDataUrlPromise = null;
        throw error;
      });
  }
  return contractLogoDataUrlPromise;
};

const embedContractAssets = async (html) => {
  const logoDataUrl = await getContractLogoDataUrl();
  return String(html ?? '')
    .replace(
      /(?:https?:\/\/[^"'\s>]+)?\/imagenes\/logo_el_copetin_redisenado\.png/gi,
      logoDataUrl,
    );
};

const getLocalDocumentAssetBaseUrl = () => {
  const configured = String(process.env.DOCUMENT_ASSET_BASE_URL ?? '').trim();
  if (configured) return configured.replace(/\/$/, '');

  const port = Number.parseInt(process.env.PORT ?? '4000', 10) || 4000;
  return `http://127.0.0.1:${port}`;
};

const embedInventoryAssets = async (html) => {
  // Las fotos no se incrustan como Base64: en órdenes grandes eso hacía crecer
  // demasiado el RSS de Node. En su lugar Chromium las solicita directamente
  // al mismo backend por loopback, evitando DNS/TLS/Nginx y manteniendo las
  // imágenes fuera del heap de Node.
  const localAssetBaseUrl = getLocalDocumentAssetBaseUrl();
  const nextHtml = String(html ?? '').replace(
    /(?:https?:\/\/[^"'\s>]+)?(\/uploads\/products\/[^"'\s>]+)/gi,
    (_match, assetPath) => `${localAssetBaseUrl}${assetPath}`,
  );

  return embedContractAssets(nextHtml);
};

const requireInternalKey = (req, res, next) => {
  if (!internalKey) {
    next();
    return;
  }

  const providedKey = String(req.get('X-App-Internal-Key') ?? '').trim();
  if (!providedKey) {
    res.status(401).json({ error: 'Clave interna requerida.' });
    return;
  }
  if (providedKey !== internalKey) {
    res.status(403).json({ error: 'Clave interna inválida.' });
    return;
  }
  next();
};

const requireContractPdfAccess = (req, res, next) => {
  const requestedId = String(req.params.id ?? '').trim();
  const token = String(req.query?.access_token ?? '').trim();

  if (token && hasValidDocumentAccessToken({
    token,
    kind: 'contract',
    identifier: requestedId,
  })) {
    next();
    return;
  }

  requireInternalKey(req, res, next);
};

const requireQuotePdfAccess = (req, res, next) => {
  const requestedId = String(req.params.id ?? '').trim();
  const token = String(req.query?.access_token ?? '').trim();

  if (token && hasValidDocumentAccessToken({
    token,
    kind: 'quote',
    identifier: requestedId,
  })) {
    next();
    return;
  }

  requireInternalKey(req, res, next);
};

const matchesIdentifier = (entry, requestedId) => [
  entry?.id,
  entry?.contractId,
  entry?.rentalId,
  entry?.contractCode,
  entry?.quoteCode,
  entry?.orderCode,
  entry?.number,
].some((value) => String(value ?? '').trim() === requestedId);

const sanitizeFilePart = (value) =>
  String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 _-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const buildContractPdfFileName = (contract, rental) => {
  const customer = sanitizeFilePart(
    contract?.customerName ?? rental?.customerName ?? '',
  ).split(' ').filter(Boolean).slice(0, 2).join(' ');
  const code = sanitizeFilePart(
    contract?.contractCode ?? rental?.contractCode ?? rental?.orderCode ?? 'contrato',
  );
  return [customer, code].filter(Boolean).join(' ').toUpperCase() || 'CONTRATO';
};

const buildQuotePdfFileName = (quote) => {
  const customer = sanitizeFilePart(quote?.customerName ?? '')
    .slice(0, 50).trim() || 'CLIENTE';
  const code = sanitizeFilePart(quote?.quoteCode ?? '').slice(0, 24).trim();
  return [customer, 'COTIZACION', code].filter(Boolean).join(' ').toUpperCase();
};

const normalizeContractPaperSize = (value) => (
  String(value ?? '').trim().toLowerCase() === 'carta' ? 'carta' : 'oficio'
);

const buildInventoryPdfFileName = (rental, contract) => {
  const customer = sanitizeFilePart(
    contract?.customerName ?? rental?.customerName ?? rental?.client ?? '',
  ).split(' ').filter(Boolean).slice(0, 2).join(' ');
  const code = sanitizeFilePart(
    rental?.orderCode ?? contract?.orderCode ?? contract?.contractCode ?? rental?.contractCode ?? 'inventario',
  );
  return [customer, code].filter(Boolean).join(' ').toUpperCase() || 'INVENTARIO';
};

const toDateKey = (value) => {
  if (!value) return '';
  const rawValue = String(value);
  const directMatch = rawValue.match(/\d{4}-\d{2}-\d{2}/);
  if (directMatch) return directMatch[0];
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getWeekRange = (dateKey) => {
  const sourceDate = dateKey ? new Date(`${dateKey}T12:00:00`) : new Date();
  if (Number.isNaN(sourceDate.getTime())) {
    return getWeekRange(toDateKey(new Date()));
  }
  const day = sourceDate.getDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const monday = new Date(sourceDate);
  monday.setDate(sourceDate.getDate() + mondayOffset);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return {
    weekStart: toDateKey(monday),
    weekEnd: toDateKey(sunday),
  };
};

const isPickupDeliveryRecord = (entry) => {
  const rawType = String(
    entry?.type ?? entry?.kind ?? entry?.direction ?? entry?.operation ?? entry?.status ?? '',
  ).toLowerCase();
  return rawType.includes('pickup')
    || rawType.includes('recojo')
    || rawType.includes('recog')
    || rawType.includes('return')
    || rawType.includes('devol');
};

const resolveContractContext = (state, requestedId) => {
  const contracts = Array.isArray(state?.contracts) ? state.contracts : [];
  const rentals = Array.isArray(state?.rentals) ? state.rentals : [];
  const allDeliveries = Array.isArray(state?.deliveries) ? state.deliveries : [];

  const contract = contracts.find((entry) => matchesIdentifier(entry, requestedId)) ?? null;
  if (!contract) return null;

  const rentalByContractId = contract?.id
    ? rentals.find((entry) =>
      String(entry?.contractId ?? '').trim() === String(contract.id).trim()
    )
    : null;
  const rentalByOrderCode = !rentalByContractId && contract?.orderCode
    ? rentals.find((entry) =>
      String(entry?.orderCode ?? '').trim() === String(contract.orderCode).trim()
    )
    : null;
  const rentalByContractCode = !rentalByContractId && !rentalByOrderCode && contract?.contractCode
    ? rentals.find((entry) =>
      String(entry?.contractCode ?? '').trim() === String(contract.contractCode).trim()
    )
    : null;
  const rental = rentalByContractId ?? rentalByOrderCode ?? rentalByContractCode ?? null;

  const deliveries = allDeliveries
    .filter((entry) =>
      (
        rental?.id
        && String(entry?.rentalId ?? '').trim() === String(rental.id).trim()
      )
      || (
        rental?.orderCode
        && String(entry?.orderCode ?? '').trim() === String(rental.orderCode).trim()
      )
      || (
        contract?.id
        && String(entry?.contractId ?? '').trim() === String(contract.id).trim()
      )
      || (
        contract?.contractCode
        && String(entry?.contractCode ?? '').trim() === String(contract.contractCode).trim()
      )
    )
    .sort((left, right) =>
      new Date(left?.createdAt ?? 0).getTime() - new Date(right?.createdAt ?? 0).getTime()
    );

  return { contract, rental, deliveries };
};

const resolveQuoteContext = (state, requestedId) => {
  const quotes = Array.isArray(state?.quotes) ? state.quotes : [];
  const quote = quotes.find((entry) => !entry?.deletedAt && matchesIdentifier(entry, requestedId))
    ?? quotes.find((entry) => matchesIdentifier(entry, requestedId))
    ?? null;
  return quote ? { quote } : null;
};

const resolveInventoryContext = (state, requestedId) => {
  const contracts = Array.isArray(state?.contracts) ? state.contracts : [];
  const rentals = Array.isArray(state?.rentals) ? state.rentals : [];
  const allDeliveries = Array.isArray(state?.deliveries) ? state.deliveries : [];

  let rental = rentals.find((entry) => matchesIdentifier(entry, requestedId)) ?? null;
  let contract = contracts.find((entry) => matchesIdentifier(entry, requestedId)) ?? null;

  if (!rental && contract) {
    rental = (
      contract?.id
        ? rentals.find((entry) =>
          String(entry?.contractId ?? '').trim() === String(contract.id).trim()
        )
        : null
    ) ?? (
      contract?.orderCode
        ? rentals.find((entry) =>
          String(entry?.orderCode ?? '').trim() === String(contract.orderCode).trim()
        )
        : null
    ) ?? (
      contract?.contractCode
        ? rentals.find((entry) =>
          String(entry?.contractCode ?? '').trim() === String(contract.contractCode).trim()
        )
        : null
    ) ?? null;
  }

  if (rental && !contract) {
    contract = (
      rental?.contractId
        ? contracts.find((entry) =>
          String(entry?.id ?? '').trim() === String(rental.contractId).trim()
        )
        : null
    ) ?? (
      rental?.orderCode
        ? contracts.find((entry) =>
          String(entry?.orderCode ?? '').trim() === String(rental.orderCode).trim()
        )
        : null
    ) ?? (
      rental?.contractCode
        ? contracts.find((entry) =>
          String(entry?.contractCode ?? '').trim() === String(rental.contractCode).trim()
        )
        : null
    ) ?? null;
  }

  const deliveries = allDeliveries
    .filter((entry) =>
      (
        rental?.id
        && String(entry?.rentalId ?? '').trim() === String(rental.id).trim()
      )
      || (
        rental?.orderCode
        && String(entry?.orderCode ?? '').trim() === String(rental.orderCode).trim()
      )
      || (
        contract?.id
        && String(entry?.contractId ?? '').trim() === String(contract.id).trim()
      )
      || (
        contract?.contractCode
        && String(entry?.contractCode ?? '').trim() === String(contract.contractCode).trim()
      )
    )
    .sort((left, right) =>
      new Date(left?.createdAt ?? 0).getTime() - new Date(right?.createdAt ?? 0).getTime()
    );

  return { contract, rental, deliveries };
};

// Serve the exact generated bytes under a real filename so Chrome's own PDF
// download button preserves it. Access is scoped to this immutable PDF only.
router.get('/__copetin_db/pdf-preview/:cacheKey/:fileName', async (req, res, next) => {
  try {
    const { cacheKey, fileName } = req.params;
    if (!hasValidDocumentAccessToken({ token: req.query.access_token, kind: 'pdf-preview', identifier: `${cacheKey}/${fileName}` })) {
      res.status(403).json({ error: 'Vista previa no autorizada o vencida. Vuelve a abrir el documento.' });
      return;
    }
    const buffer = await readCachedDocumentPdf(cacheKey, fileName);
    if (!buffer) { res.sendStatus(404); return; }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(buffer);
  } catch (error) { next(error); }
});

router.post(
  '/__copetin_db/contracts/:id/pdf-access',
  requireInternalKey,
  (req, res) => {
    const requestedId = String(req.params.id ?? '').trim();
    if (!requestedId) {
      res.status(400).json({ error: 'Debes indicar el contrato.' });
      return;
    }

    const paperSize = normalizeContractPaperSize(req.query?.paper ?? req.body?.paper);
    const token = createDocumentAccessToken({
      kind: 'contract',
      identifier: requestedId,
    });
    const encodedId = encodeURIComponent(requestedId);
    const encodedToken = encodeURIComponent(token);
    const encodedPaperSize = encodeURIComponent(paperSize);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      paperSize,
      url: `/__copetin_db/contracts/${encodedId}/pdf?paper=${encodedPaperSize}&access_token=${encodedToken}`,
      expiresInMs: DOCUMENT_ACCESS_TOKEN_TTL_MS,
    });
  },
);

router.get('/__copetin_db/contracts/:id/book.xlsx', requireInternalKey, async (req, res, next) => {
  try {
    const snapshot = await getStateSnapshot();
    const context = resolveContractContext(snapshot?.state, String(req.params.id || '').trim());
    if (!context?.contract) return res.status(404).json({error:'Contrato no encontrado.'});
    if (context.contract._summaryOnly) return res.status(409).json({error:'No se dispone del contrato completo para exportar.'});
    const report = buildContractDocumentHtml({contract:context.contract,rental:context.rental || {},deliveries:context.deliveries,
      settings:snapshot.state?.settings || {},items:snapshot.state?.items || [],cashMovements:snapshot.state?.cashMovements || [],documentKind:'book',bookOutput:'data'});
    const workbook = await buildContractBookWorkbook(report);
    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition',`attachment; filename="Reporte-para-libro-${sanitizeFilePart(report.code)}.xlsx"`);
    res.setHeader('Cache-Control','no-store');
    res.send(Buffer.from(buffer));
  } catch(error) {next(error);}
});

router.get(
  '/__copetin_db/contracts/:id/pdf',
  requireContractPdfAccess,
  async (req, res, next) => {
    const startedAt = Date.now();
    try {
      const requestedId = String(req.params.id ?? '').trim();
      const isThermal = req.query?.layout === 'thermal';
      const isBookReport = req.query?.layout === 'book' || isThermal;
      const paperSize = isBookReport ? 'carta' : normalizeContractPaperSize(req.query?.paper);
      if (!requestedId) {
        res.status(400).json({ error: 'Debes indicar el contrato.' });
        return;
      }

      const snapshot = await getStateSnapshot();
      const context = resolveContractContext(snapshot?.state, requestedId);
      if (!context?.contract) {
        res.status(404).json({ error: 'Contrato no encontrado.' });
        return;
      }

      if (context.contract?._summaryOnly) {
        res.status(409).json({
          error: 'El servidor no dispone del contrato completo para generar el PDF.',
        });
        return;
      }

      const reportContent = buildContractDocumentHtml({
        contract: context.contract,
        cashMovements: snapshot?.state?.cashMovements ?? [],
        rental: context.rental ?? {},
        deliveries: context.deliveries,
        settings: snapshot?.state?.settings ?? {},
        items: Array.isArray(snapshot?.state?.items) ? snapshot.state.items : [],
        paperSize,
        documentKind: isBookReport ? 'book' : 'contract',
        ...(isThermal ? { bookOutput: 'data' } : {}),
      });
      const rawHtml = isThermal ? buildContractBookTicket(reportContent) : reportContent;
      const html = await embedContractAssets(rawHtml);

      const result = await renderHtmlDocumentToPdf({
        html,
        baseUrl: `${req.protocol}://${req.get('host')}`,
        fileName: `${isThermal ? 'TICKET-' : isBookReport ? 'LIBRO-' : ''}${buildContractPdfFileName(context.contract, context.rental)}`,
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${result.fileName}"`);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
      res.setHeader('X-Document-Cache', result.cacheHit ? 'HIT' : 'MISS');
      res.setHeader('X-Document-Key', result.cacheKey);
      res.setHeader('X-Document-Duration-Ms', String(Date.now() - startedAt));
      res.setHeader('X-Contract-Paper-Size', isThermal ? '80mm' : paperSize);
      const previewToken = createDocumentAccessToken({
        kind: 'pdf-preview', identifier: `${result.cacheKey}/${result.fileName}`, ttlMs: 24 * 60 * 60 * 1000,
      });
      res.setHeader('X-Document-Viewer-Url', `/__copetin_db/pdf-preview/${result.cacheKey}/${encodeURIComponent(result.fileName)}?access_token=${encodeURIComponent(previewToken)}`);
      res.setHeader('Access-Control-Expose-Headers', 'X-Document-Viewer-Url, X-Document-Cache, X-Document-Duration-Ms');
      res.send(result.buffer);
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/__copetin_db/quotes/:id/pdf-access',
  requireInternalKey,
  (req, res) => {
    const requestedId = String(req.params.id ?? '').trim();
    if (!requestedId) {
      res.status(400).json({ error: 'Debes indicar la cotizacion.' });
      return;
    }

    const paperSize = normalizeContractPaperSize(req.query?.paper ?? req.body?.paper);
    const token = createDocumentAccessToken({
      kind: 'quote',
      identifier: requestedId,
    });
    const encodedId = encodeURIComponent(requestedId);
    const encodedToken = encodeURIComponent(token);
    const encodedPaperSize = encodeURIComponent(paperSize);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      paperSize,
      url: `/__copetin_db/quotes/${encodedId}/pdf?paper=${encodedPaperSize}&access_token=${encodedToken}`,
      expiresInMs: DOCUMENT_ACCESS_TOKEN_TTL_MS,
    });
  },
);

router.get(
  '/__copetin_db/quotes/:id/pdf',
  requireQuotePdfAccess,
  async (req, res, next) => {
    const startedAt = Date.now();
    try {
      const requestedId = String(req.params.id ?? '').trim();
      const isBookReport = req.query?.layout === 'book';
      const paperSize = isBookReport ? 'carta' : normalizeContractPaperSize(req.query?.paper);
      if (!requestedId) {
        res.status(400).json({ error: 'Debes indicar la cotizacion.' });
        return;
      }

      const snapshot = await getStateSnapshot();
      const context = resolveQuoteContext(snapshot?.state, requestedId);
      if (!context?.quote) {
        res.status(404).json({ error: 'Cotizacion no encontrada.' });
        return;
      }

      const quote = context.quote;
      const rawHtml = buildContractDocumentHtml({
        contract: quote,
        rental: quote,
        deliveries: [],
        settings: snapshot?.state?.settings ?? {},
        items: Array.isArray(snapshot?.state?.items) ? snapshot.state.items : [],
        paperSize,
        documentKind: isBookReport ? 'book_quote' : 'quote',
      });
      const html = await embedContractAssets(rawHtml);

      const result = await renderHtmlDocumentToPdf({
        html,
        baseUrl: `${req.protocol}://${req.get('host')}`,
        fileName: isBookReport ? `Reporte-para-libro-${sanitizeFilePart(quote.quoteCode || quote.id)}.pdf` : buildQuotePdfFileName(quote),
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${result.fileName}"`);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
      res.setHeader('X-Document-Cache', result.cacheHit ? 'HIT' : 'MISS');
      res.setHeader('X-Document-Key', result.cacheKey);
      res.setHeader('X-Document-Duration-Ms', String(Date.now() - startedAt));
      res.setHeader('X-Quote-Paper-Size', paperSize);
      const previewToken = createDocumentAccessToken({
        kind: 'pdf-preview', identifier: `${result.cacheKey}/${result.fileName}`, ttlMs: 24 * 60 * 60 * 1000,
      });
      res.setHeader('X-Document-Viewer-Url', `/__copetin_db/pdf-preview/${result.cacheKey}/${encodeURIComponent(result.fileName)}?access_token=${encodeURIComponent(previewToken)}`);
      res.setHeader('Access-Control-Expose-Headers', 'X-Document-Viewer-Url, X-Document-Cache, X-Document-Duration-Ms');
      res.send(result.buffer);
    } catch (error) {
      next(error);
    }
  },
);

router.get(['/api/public/quotes/:id/pdf', '/__copetin_db/public/quotes/:id/pdf'], async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const requestedId = String(req.params.id ?? '').trim();
    const token = String(req.query?.token ?? '').trim();
    if (!requestedId) {
      res.status(400).json({ error: 'Debes indicar la cotizacion.' });
      return;
    }

    const snapshot = await getStateSnapshot();
    const context = resolveQuoteContext(snapshot?.state, requestedId);
    if (!context?.quote) {
      res.status(404).json({ error: 'Cotizacion no encontrada.' });
      return;
    }
    if (!hasValidPublicQuoteAccess(context.quote, token)) {
      res.status(403).json({ error: 'El enlace de descarga no es valido.' });
      return;
    }

    const quote = context.quote;
    const paperSize = 'carta';
    const rawHtml = buildContractDocumentHtml({
      contract: quote,
      rental: quote,
      deliveries: [],
      settings: snapshot?.state?.settings ?? {},
      items: Array.isArray(snapshot?.state?.items) ? snapshot.state.items : [],
      paperSize,
      documentKind: 'quote',
    });
    const html = await embedContractAssets(rawHtml);
    const result = await renderHtmlDocumentToPdf({
      html,
      baseUrl: `${req.protocol}://${req.get('host')}`,
      fileName: buildQuotePdfFileName(quote),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.setHeader('Content-Length', String(result.buffer.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Document-Duration-Ms', String(Date.now() - startedAt));
    res.send(result.buffer);
  } catch (error) {
    next(error);
  }
});

router.get(
  '/__copetin_db/inventory-orders/:id/pdf',
  requireInternalKey,
  async (req, res, next) => {
    const startedAt = Date.now();
    try {
      const requestedId = String(req.params.id ?? '').trim();
      if (!requestedId) {
        res.status(400).json({ error: 'Debes indicar la orden de inventario.' });
        return;
      }

      const snapshot = await getStateSnapshot();
      const state = snapshot?.state ?? {};
      const context = resolveInventoryContext(state, requestedId);
      if (!context?.rental) {
        res.status(404).json({ error: 'Orden de inventario no encontrada.' });
        return;
      }

      context.rental = recoverInventoryDocumentRental(context.rental, context.contract);
      if (context.rental?._summaryOnly || context.contract?._summaryOnly) {
        res.status(409).json({
          error: 'El servidor no dispone de la orden completa para generar el PDF.',
        });
        return;
      }

      const deliveryOut = context.deliveries.find((entry) => !isPickupDeliveryRecord(entry))
        ?? context.deliveries[0]
        ?? null;
      const baseDate = toDateKey(
        context.contract?.deliveryDate
        ?? deliveryOut?.scheduledDate
        ?? context.rental?.rentalDate
        ?? context.rental?.createdAt,
      );
      const { weekStart, weekEnd } = getWeekRange(baseDate);

      const buildStartedAt = Date.now();
      const rawHtml = buildWeeklyInventoryHtml({
        rentals: [context.rental],
        contracts: context.contract ? [context.contract] : [],
        deliveries: context.deliveries,
        settings: state?.settings ?? {},
        items: Array.isArray(state?.items) ? state.items : [],
        weekStart,
        weekEnd,
        format: 'individual',
        targetRentalId: context.rental?.id ?? '',
        targetOrderCode: context.rental?.orderCode ?? context.contract?.orderCode ?? '',
        targetContractCode: context.contract?.contractCode ?? context.rental?.contractCode ?? '',
      });
      const buildDurationMs = Date.now() - buildStartedAt;

      const assetStartedAt = Date.now();
      const html = await embedInventoryAssets(rawHtml);
      const assetDurationMs = Date.now() - assetStartedAt;

      console.info('[inventory-pdf] Documento preparado.', {
        orderCode: context.rental?.orderCode ?? context.contract?.orderCode ?? '',
        rentalId: context.rental?.id ?? '',
        rawHtmlBytes: Buffer.byteLength(rawHtml, 'utf8'),
        htmlBytes: Buffer.byteLength(html, 'utf8'),
        rentalItems: Array.isArray(context.rental?.items) ? context.rental.items.length : 0,
        rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      });

      const renderStartedAt = Date.now();
      const result = await renderHtmlDocumentToPdf({
        html,
        baseUrl: `${req.protocol}://${req.get('host')}`,
        fileName: buildInventoryPdfFileName(context.rental, context.contract),
        imageOptimization: {
          selector: '.wi-product img',
          maxWidth: 180,
          maxHeight: 180,
          quality: 0.72,
          mimeType: 'image/jpeg',
        },
      });
      const renderDurationMs = Date.now() - renderStartedAt;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${result.fileName}"`);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
      res.setHeader('X-Document-Cache', result.cacheHit ? 'HIT' : 'MISS');
      res.setHeader('X-Document-Key', result.cacheKey);
      res.setHeader('X-Document-Duration-Ms', String(Date.now() - startedAt));
      res.setHeader(
        'Server-Timing',
        `inventory-build;dur=${buildDurationMs}, inventory-assets;dur=${assetDurationMs}, inventory-pdf;dur=${renderDurationMs}`,
      );
      if (result.imageOptimizationStats) {
        res.setHeader(
          'X-Document-Optimized-Images',
          String(result.imageOptimizationStats.optimizedCount ?? 0),
        );
      }
      res.send(result.buffer);
    } catch (error) {
      next(error);
    }
  },
);

router.get('/__copetin_db/inventory/item-loans/:id/pdf', requireInternalKey, async (req, res, next) => {
  try {
    const snapshot = await getStateSnapshot();
    const loan = (snapshot.state?.itemLoans ?? []).find(row => row.id === req.params.id && !row.deletedAt);
    if (!loan) { res.status(404).json({ error: 'Préstamo no encontrado.' }); return; }
    const html = await embedContractAssets(buildItemLoanDocumentHtml({ loan, settings: snapshot.state?.settings ?? {} }));
    const result = await renderHtmlDocumentToPdf({ html, fileName: `PRESTAMO-${loan.code}` });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${result.fileName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Length', String(result.buffer.length));
    res.send(result.buffer);
  } catch (error) { next(error); }
});

const attendanceBatchRequests = new Map();
router.post('/__copetin_db/attendance/slips-print', requireInternalKey, async (req, res, next) => {
  try {
    const snapshot = await getStateSnapshot();
    const actor = (snapshot.state?.users ?? []).find(row => String(row.id) === String(req.body?.actorId));
    if (!canManageAttendance(actor)) return res.status(403).json({ error: 'No tienes permiso para imprimir boletas.' });
    const period = { dateFrom: req.body?.dateFrom, dateTo: req.body?.dateTo };
    validateSlipPrintPeriod(period);
    const key = period.dateFrom + ':' + period.dateTo;
    let task = attendanceBatchRequests.get(key);
    if (!task) {
      task = (async () => {
        const prepared = await prepareAllAttendanceSlips({ state: snapshot.state, period, actor, maxIntervalHours: req.body?.maxIntervalHours ?? 18,
          archive: { list: listAttendanceSlips, save: saveAttendanceSlip, reserveSlipNumber },
          renderBatch: documents => renderAttendanceSlipBatch(documents, async ({ html, fileName }) => renderHtmlDocumentToPdf({ html: await embedContractAssets(html), fileName })),
        });
        return buildAttendanceSlipsPrint(prepared.rows, readAttendanceSlip);
      })();
      attendanceBatchRequests.set(key, task);
      task.finally(() => { if (attendanceBatchRequests.get(key) === task) attendanceBatchRequests.delete(key); }).catch(() => {});
    }
    const buffer = await task;
    res.type('pdf').set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', `inline; filename="Boletas-${period.dateFrom}_${period.dateTo}.pdf"`);
    res.send(buffer);
  } catch (error) { if (error.statusCode) return res.status(error.statusCode).json({ error: error.message }); next(error); }
});

router.post('/__copetin_db/attendance/basic-report', requireInternalKey, async (req, res, next) => {
  try {
    const snapshot = await getAttendanceStateSnapshot();
    const actor = (snapshot.state?.users ?? []).find(row => String(row.id) === String(req.body?.actorId));
    if (!canManageAttendance(actor)) return res.status(403).json({ error: 'No tienes permiso para imprimir el reporte básico de asistencia.' });
    const report = buildAttendanceBasicReport((snapshot.state?.attendanceRecords ?? []).filter(createAttendanceVisibility(snapshot.state?.users)), {
      dateFrom: req.body?.dateFrom, dateTo: req.body?.dateTo, type: req.body?.type ?? 'all', query: String(req.body?.query ?? '').trim(),
    });
    const result = await renderHtmlDocumentToPdf({ html: buildAttendanceBasicReportHtml(report), fileName: `Asistencia-basica-${report.dateFrom}_${report.dateTo}.pdf` });
    res.type('pdf').set('Cache-Control', 'private, no-store').set('Content-Disposition', `inline; filename="${result.fileName}"`).send(result.buffer);
  } catch (error) { if (error.statusCode) return res.status(error.statusCode).json({ error: error.message }); next(error); }
});

router.post('/__copetin_db/attendance/work-hours-report', requireInternalKey, async (req,res,next) => {
 try {
   const snapshot=await getStateSnapshot();
   const actor=(snapshot.state?.users??[]).find(row=>String(row.id)===String(req.body?.actorId));
   if(!canManageAttendance(actor)) return res.status(403).json({error:'No tienes permiso para imprimir este registro.'});
   const report=buildWorkedHoursRegister(snapshot.state,{dateFrom:req.body.dateFrom,dateTo:req.body.dateTo,maxIntervalHours:req.body.maxIntervalHours??18});
   const logo=await fs.readFile(path.join(projectRoot,'public/imagenes/logo_el_copetin_redisenado.png'));
   const html=buildWorkedHoursRegisterHtml(report,{logoUrl:'data:image/png;base64,'+logo.toString('base64')});
   const result=await renderHtmlDocumentToPdf({html,fileName:'Registro-horas-'+report.dateFrom+'_'+report.dateTo+'.pdf'});
   res.type('pdf');res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Disposition','inline; filename="'+result.fileName+'"');res.send(result.buffer);
 } catch(error){if(error.statusCode)return res.status(error.statusCode).json({error:error.message});next(error);}
});

// Compatibility endpoint for other document types that still send HTML.
router.post('/__copetin_db/documents/render-pdf', requireInternalKey, async (req, res, next) => {
  try {
    let slipActor;
    if (req.body?.slip) {
      const snapshot = await getStateSnapshot();
      slipActor = (snapshot.state?.users ?? []).find(user => String(user.id) === String(req.body.actorId));
      if (!canManageAttendance(slipActor)) return res.status(403).json({ error: 'No tienes permiso para generar boletas.' });
      if (!createAttendanceVisibility(snapshot.state?.users)(req.body.slip)) return res.status(409).json({ error: 'No se pueden generar boletas para un usuario suspendido.' });
    }
    const html = String(req.body?.html ?? '');
    if (!html.trim()) {
      res.status(400).json({ error: 'Debes enviar el contenido del documento.' });
      return;
    }

    if (Buffer.byteLength(html, 'utf8') > maxDocumentHtmlBytes) {
      res.status(413).json({ error: 'El documento supera el tamaño máximo permitido.' });
      return;
    }

    const slipNumber = slipActor ? await reserveSlipNumber() : undefined;
    const result = await renderHtmlDocumentToPdf({
      html: slipActor ? html.replace('N° {{SLIP_NUMBER}}</span>', 'N° ' + slipNumber + '</span>') : html,
      baseUrl: req.body?.baseUrl,
      fileName: req.body?.fileName,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${result.fileName}"`);
    res.setHeader('Content-Length', String(result.buffer.length));
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    res.setHeader('X-Document-Cache', result.cacheHit ? 'HIT' : 'MISS');
    res.setHeader('X-Document-Key', result.cacheKey);
    if (req.body?.slip && slipActor) await saveAttendanceSlip(result.buffer, { ...req.body.slip, slipNumber }, slipActor);
    res.send(result.buffer);
  } catch (error) {
    next(error);
  }
});

export default router;
