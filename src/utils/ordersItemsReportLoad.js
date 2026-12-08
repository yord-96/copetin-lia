export function composeOrdersItemsReportEntry(summary, fullContract, fullRental) {
  if (!fullContract || fullContract._summaryOnly || fullRental?._summaryOnly) {
    throw new Error('No se recibieron los ítems completos del contrato ' + (summary.contractCode || summary.id));
  }
  // Full API records omit this marker. Never inherit it from the list summary.
  return {contract: {...summary, ...fullContract, _summaryOnly: false, responsibleName: summary.responsibleName}, rental: fullRental};
}

// Bound detail requests so a weekly report does not flood the server.
export async function loadOrdersItemsReportEntries(contracts, loadTarget) {
  const entries = new Array(contracts.length);
  let next = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < contracts.length) {
      const index = next++;
      try {
        const entry = await loadTarget(contracts[index]);
        if (!entry?.contract || entry.contract._summaryOnly || entry.rental?._summaryOnly) {
          throw new Error('No se recibieron los ítems completos del contrato ' + (contracts[index].contractCode || contracts[index].id));
        }
        entries[index] = entry;
      } catch (error) { failed = true; throw error; }
    }
  }
  await Promise.all(Array.from({length: Math.min(2, contracts.length)}, worker));
  return entries;
}
