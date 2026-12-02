const isoDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export function validateSlipPrintPeriod({ dateFrom, dateTo }) {
  if (!isoDate(dateFrom) || !isoDate(dateTo) || dateFrom > dateTo) throw Object.assign(new Error('Selecciona un período válido.'), { statusCode: 400 });
}
export function selectSlipsForPrint(rows, { dateFrom, dateTo }) {
  return rows.filter(row => isoDate(row.dateFrom) && isoDate(row.dateTo) && row.dateFrom >= dateFrom && row.dateTo <= dateTo)
    .sort((a, b) => String(a.personName).localeCompare(String(b.personName), 'es') || String(b.createdAt).localeCompare(String(a.createdAt)) || String(a.id).localeCompare(String(b.id)));
}
