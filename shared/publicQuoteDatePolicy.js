export const PUBLIC_DECEMBER_QUOTE_MESSAGE = 'Diciembre ya está ocupado casi en su totalidad. Para consultar disponibilidad y realizar tu cotización, visítanos en nuestras oficinas, en la calle Batallón Colorados y Tocopilla.';
export const isPublicQuoteDateBlocked = value => /^\d{4}-12-\d{2}$/.test(String(value ?? '').trim());
