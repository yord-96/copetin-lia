// The old 'responsible' field stores the recipient, not the person who entered it.
export const getCashMovementBeneficiary = row => String(row?.beneficiaryName ?? row?.responsible ?? '').trim();
export const getCashMovementRegistrant = row => [row?.registeredByName, row?.createdByName, row?.userName, row?.createdBy].map(value => String(value ?? '').trim()).find(Boolean) || 'Sin registro de usuario';
export const getCashMovementRegistrantId = row => row?.registeredById ?? row?.createdById ?? row?.userId ?? null;
