const qty = n => Math.max(0, Math.trunc(Number(n) || 0));
const money = n => Number(Number(n || 0).toFixed(2));
const idOf = line => String(line.itemId || '').trim();
const keyOf = (line, index) => String(line.lineKey || line.returnLineKey ||
  `${line.comboLineKey || 'item'}-${line.itemId || 'sin-item'}-${line.comboRuleIndex ?? index}-${index}`).trim();

export function hasClosedReturn(rental) {
  return Boolean(rental && !rental.deletedAt && rental.status !== 'cancelled'
    && !rental.operational?.clientPendingPickup?.active
    && (rental.status === 'returned' || rental.returnedAt || rental.operational?.inventoryStatus === 'devuelto'));
}

// Match stable keys first. A reordered legacy line can change its generated key.
function differences(items, previous) {
  const pool = previous.map((line,index) => ({id:idOf(line), key:keyOf(line,index), left:qty(line.quantity)}));
  const rows = items.map((line,index) => ({...line, sourceLineIndex:index, lineKey:keyOf(line,index), quantity:qty(line.quantity)}));
  for (const exact of [true,false]) {
    for (const row of rows) {
      for (const old of pool) {
        if (!row.quantity) break;
        if (!old.left || !old.id || old.id !== idOf(row) || (exact && old.key !== row.lineKey)) continue;
        const used = Math.min(old.left,row.quantity);
        old.left -= used;
        row.quantity -= used;
      }
    }
  }
  return rows.filter(row => row.quantity && idOf(row));
}

export function pendingReturnItems(rental) {
  const alert = rental?.operational?.revisionAlert;
  if (!alert?.active || !hasClosedReturn(rental)) return [];
  const items = rental.items || [];
  if (Array.isArray(alert.additions)) {
    return alert.additions.flatMap(add => {
      const line = items[add.sourceLineIndex];
      if (!line || idOf(line) !== idOf(add) || qty(line.quantity) < add.quantity) return [];
      return [{...line,...add}];
    });
  }
  // Older edits stored the editor and timestamp but no before/after snapshot.
  const report = (rental.returnReport || []).filter(row => !row.deletedAt);
  if (!report.length || report.some(row => !idOf(row))) return [];
  const previous = report.map(row => ({...row, quantity:qty(row.returnedQty)+qty(row.damagedQty)+qty(row.missingQty)}));
  return differences(items,previous).map(row => ({...row, changes:[{
    quantity:row.quantity, changedAt:alert.changedAt, changedByName:alert.changedByName, inferred:true,
  }]}));
}

export function addedAfterReturn(rental, next, editor) {
  const previous = pendingReturnItems(rental);
  const baseline = (rental.items || []).map((line,index) => ({
    ...line, quantity:qty(line.quantity) - (previous.find(row => row.sourceLineIndex === index)?.quantity || 0),
  }));
  const credits = previous.flatMap(line => line.changes.map(change => ({...change,itemId:line.itemId,lineKey:line.lineKey})));
  return differences(next,baseline).map(row => {
    let left = row.quantity;
    const changes = [];
    for (const exact of [true,false]) for (const change of credits) {
      if (!left || !change.quantity || idOf(change)!==idOf(row) || (exact && change.lineKey!==row.lineKey)) continue;
      const quantity = Math.min(change.quantity,left);
      changes.push({...change,quantity});
      change.quantity -= quantity;
      left -= quantity;
    }
    if (left) changes.push({...editor,quantity:left});
    const {sourceLineIndex,lineKey,itemId,itemName,quantity} = row;
    return {sourceLineIndex,lineKey,itemId,itemName,quantity,changes};
  });
}

const reject = message => { throw Object.assign(new Error(message), {statusCode:409}); };

// Closed rentals already released their inventory. Good returns never add stock again.
export function regularizeReturn(state, rental, payload, makeId) {
  const alert = rental.operational?.revisionAlert;
  const pending = pendingReturnItems(rental);
  const incoming = payload.returnedItems;
  if (!pending.length || !alert.changedAt || alert.changedAt !== payload.regularizeRevision ||
      !Array.isArray(incoming) || incoming.length !== pending.length || payload.partialReturn)
    reject('La revisión cambió o ya fue regularizada. Vuelve a abrir Movimiento.');
  const now = new Date().toISOString();
  const userName = String(payload.userName || payload.createdByName || 'Inventario');
  const changed = new Map(), movements = [];
  let customer = 0, internal = 0;
  const report = pending.map((line,index) => {
    const input = incoming[index];
    const {itemId,itemName,lineKey,quantity:expectedQty,sourceLineIndex} = line;
    const {returnedQty,damagedQty,missingQty} = input;
    if (lineKey !== input.lineKey || sourceLineIndex !== input.sourceLineIndex || idOf(line)!==idOf(input)
        || ![returnedQty,damagedQty,missingQty].every(n=>Number.isSafeInteger(n)&&n>=0)
        || returnedQty+damagedQty+missingQty!==expectedQty || Number(input.pendingClientQty || 0)!==0)
      reject('Revisa las cantidades añadidas de '+itemName+'.');
    const damageNote = String(input.damageNote || '').trim();
    if ((damagedQty || missingQty) && !damageNote) reject('Indica la observación de '+itemName+'.');
    const chargeOwner = input.chargeOwner || 'cliente';
    if (!['cliente','transporte','lavado'].includes(chargeOwner)) reject('Responsable inválido.');
    const damagedUnitChargeBs = damagedQty ? Number(input.damagedUnitChargeBs) : 0;
    const missingUnitChargeBs = missingQty ? Number(input.missingUnitChargeBs) : 0;
    if (![damagedUnitChargeBs,missingUnitChargeBs].every(n=>Number.isFinite(n)&&n>=0)) reject('Revisa los importes.');
    const damagedFeeBs=money(damagedQty*damagedUnitChargeBs), missingFeeBs=money(missingQty*missingUnitChargeBs);
    const penaltyBs=money(damagedFeeBs+missingFeeBs);
    if (chargeOwner==='cliente') customer+=penaltyBs;
    else internal+=penaltyBs;
    const item = state.items.find(i=>String(i.id)===idOf(line));
    const originalExpectedQty = qty(rental.items[sourceLineIndex].quantity);
    const previousProcessedQty = originalExpectedQty-expectedQty;
    const internalExpectedQty = line.controlsStock===false || item?.controlsStock===false ? 0
      : Math.min(expectedQty,qty((line.internalReservedQty ?? originalExpectedQty-qty(line.supplierBackedQty))-previousProcessedQty));
    const damagedStockLossQty=Math.min(damagedQty,internalExpectedQty);
    const missingStockLossQty=Math.min(missingQty,internalExpectedQty-damagedStockLossQty);
    for (const [lossType,units,unitValueBs] of [['danado',damagedStockLossQty,damagedUnitChargeBs],['faltante',missingStockLossQty,missingUnitChargeBs]]) {
      if (!units) continue;
      if (!item || item.deletedAt || qty(item.availableStock)<units || qty(item.totalStock)<units)
        reject('Stock insuficiente para registrar la baja de '+itemName+'. Revisa inventario.');
      const beforeTotalStock=Number(item.totalStock), beforeAvailableStock=Number(item.availableStock);
      item.totalStock-=units;
      item.availableStock-=units;
      item.updatedAt=now;
      changed.set(itemId,item);
      movements.push({id:makeId('mov'),itemId,itemName,category:item.category,type:'salida',lossType,
        reason:'Regularización de '+lossType+' · '+(rental.contractCode || rental.orderCode),note:damageNote,
        sourceType:'rental_return_loss',sourceRentalId:rental.id,sourceId:rental.id,sourceContractId:rental.contractId,
        contractCode:rental.contractCode,orderCode:rental.orderCode,reference:rental.orderCode,deltaUnits:-units,
        beforeTotalStock,beforeAvailableStock,afterTotalStock:item.totalStock,afterAvailableStock:item.availableStock,
        unitValueBs,lossValueBs:money(units*unitValueBs),createdAt:now,userName,userRole:payload.userRole});
    }
    // A separate charge key prevents a new shortage from superseding a closed shortage.
    const receiptKey = previousProcessedQty ? makeId('addition') : lineKey;
    return {itemId,itemName,lineKey:receiptKey,sourceLineKey:lineKey,expectedQty,
      originalExpectedQty:expectedQty,previousProcessedQty:0,internalExpectedQty,
      returnedQty,damagedQty,missingQty,damageNote,chargeOwner,damagedUnitChargeBs,missingUnitChargeBs,
      damagedFeeBs,missingFeeBs,penaltyBs,damagedStockLossQty,missingStockLossQty,
      stockLossQty:damagedStockLossQty+missingStockLossQty,returnedToAvailableQty:0,pendingClientQty:0,
      regularizedAt:now,regularizedByName:userName,changes:line.changes};
  });
  (state.inventoryMovements ??= []).unshift(...movements);
  (rental.returnReport ??= []).push(...report);
  const op = rental.operational;
  if (op.dispatchReview?.items?.length) {
    op.dispatchReview.items.push(...report.map(line => ({
      lineKey:line.lineKey,sourceLineKey:line.sourceLineKey,itemId:line.itemId,itemName:line.itemName,
      expectedQty:line.expectedQty,dispatchedQty:line.expectedQty,regularizedAt:now,regularizedByName:userName,
    })));
  }
  op.inventoryStatus='devuelto';
  if (report.some(r=>r.damagedQty || r.missingQty)) op.returnReview={...op.returnReview,status:'issues'};
  op.revisionAlert={...alert,active:false,resolvedAt:now,resolvedByName:userName,resolutionNote:String(payload.returnReview?.note || '')};
  rental.updatedAt=now;
  if (customer || internal) {
    const settlement=rental.returnSettlement ??= {};
    rental.internalPenaltiesBs=settlement.internalPenaltiesBs=money(Number(settlement.internalPenaltiesBs ?? rental.internalPenaltiesBs ?? 0)+internal);
    rental.penaltiesBs=settlement.penaltiesBs=money(Number(settlement.penaltiesBs ?? rental.penaltiesBs ?? 0)+customer);
    if (customer) {
      // Preserve prior settlements. Never generate a second receipt or refund.
      const refund=money(settlement.refundBs ?? rental.refundBs);
      const refs = new Set([rental.id,rental.contractId,rental.orderCode,rental.contractCode].filter(Boolean).map(String));
      const refunded = (state.cashMovements || []).some(m => !m.deletedAt && !m.voidedAt &&
        [m.sourceId,m.linkedRentalId,m.linkedContractId,m.linkedOrderCode,m.contractCode].some(key=>refs.has(String(key))) &&
        /devolucion garantia|garantia devuelta|guarantee refund/.test(
          [m.type,m.category,m.accountingTag].join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[_-]+/g,' ')));
      const covered=refunded || settlement.settledAt || settlement.economicResetAt ? 0 : Math.min(refund,customer);
      rental.refundBs=settlement.refundBs=money(refund-covered);
      settlement.totalDiscountAgainstDepositBs=money(money(settlement.totalDiscountAgainstDepositBs)+customer);
      settlement.discountCoveredByDepositBs=money(money(settlement.discountCoveredByDepositBs)+covered);
      settlement.pendingCollectionBs=money(money(settlement.pendingCollectionBs)+customer-covered);
      if (settlement.pendingCollectionBs>0) {
        settlement.accountingStatus='saldo_pendiente';
        rental.accountingStatus='finalizado_pendiente_cobro';
        for (const part of [rental.payment ??= {},rental.totals ??= {}]) {
          part.pendingPaymentBs=settlement.pendingCollectionBs;
          part.status='saldo_pendiente';
        }
      }
    }
  }
  return {rental,items:[...changed.values()],movements};
}
