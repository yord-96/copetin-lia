const isoDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export function validateSlipPrintPeriod({ dateFrom, dateTo }) {
  if (!isoDate(dateFrom) || !isoDate(dateTo) || dateFrom > dateTo) throw Object.assign(new Error('Selecciona un período válido.'), { statusCode: 400 });
}
