// Match only stored IDs: never select a money account by similar names or phones.
export function contractVipClient(clients = [], contract = {}) {
  const id = String(contract.clientId ?? '').trim();
  if (!id) return null;
  const client = clients.find(row => row.prepaidEnabled && !row.deletedAt && !row.mergedIntoClientId
    && [row.id, ...(row.mergedClientIds || [])].some(value => String(value).trim() === id));
  return client ? {id: client.id, name: client.name || client.companyName || '', prepaidEnabled: true} : null;
}
