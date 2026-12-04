const nameKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');

export const isAttendanceUserSuspended = user => ['suspended', 'suspendido', 'suspendida'].includes(String(user?.status ?? '').trim().toLowerCase());

// Current account status governs attendance views, including historical periods.
// IDs take precedence; legacy name-only rows are hidden only when every matching
// account is suspended, so an active namesake is never excluded by accident.
export function createAttendanceVisibility(users = []) {
  const suspendedIds = new Set(users.filter(isAttendanceUserSuspended).map(user => String(user.id)));
  const names = new Map();
  for (const user of users) {
    for (const name of [user.fullName, user.username].map(nameKey).filter(Boolean)) {
      const statuses = names.get(name) ?? [];
      statuses.push(isAttendanceUserSuspended(user));
      names.set(name, statuses);
    }
  }
  return row => {
    const key = String(row?.personKey ?? '');
    const id = String(row?.userId || (key.startsWith('id:') ? key.slice(3) : ''));
    if (id) return !suspendedIds.has(id);
    const name = nameKey(row?.userName || row?.personName || (key.startsWith('manual:') ? key.slice(7) : ''));
    const matches = names.get(name);
    return !matches?.length || !matches.every(Boolean);
  };
}
