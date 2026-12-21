// El fin de la reserva sigue el dueDate de contractTransactions.
export function isPastStockPeriod({ eventDate, deliveryDate, pickupDate, pickupDateMode }, today) {
  const due = pickupDateMode === 'coordinate'
    ? eventDate || deliveryDate
    : pickupDate || deliveryDate || eventDate;
  return Boolean(today && eventDate && eventDate < today && due && due < today);
}
