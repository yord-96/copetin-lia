import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
const directory = () => path.resolve(process.env.ATTENDANCE_SLIPS_DIR || 'data/attendance-slips');
const file = id => { if (!/^[a-f0-9-]{36}$/.test(id)) throw Object.assign(new Error('Boleta no encontrada.'), { statusCode: 404 }); return path.join(directory(), id + '.json'); };
export async function saveAttendanceSlip(buffer, metadata, actor) {
  const id = crypto.randomUUID();
  const row = { id, slipNumber: metadata.slipNumber, personKey: String(metadata.personKey || '').slice(0, 200), reference: String(metadata.reference || '').slice(0, 80), personName: String(metadata.personName || '').slice(0, 160), dateFrom: String(metadata.dateFrom || '').slice(0, 10), dateTo: String(metadata.dateTo || '').slice(0, 10), date: String(metadata.date || '').slice(0, 10), createdAt: new Date().toISOString(), createdBy: actor.fullName, pdf: buffer.toString('base64') };
  await fs.mkdir(directory(), { recursive: true });
  const target = file(id), temporary = target + '.tmp';
  await fs.writeFile(temporary, JSON.stringify(row), { flag: 'wx' });
  await fs.rename(temporary, target);
  return id;
}
export async function listAttendanceSlips() {
  const names = await fs.readdir(directory()).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const rows = await Promise.all(names.filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(async name => { const { pdf: _pdf, ...row } = JSON.parse(await fs.readFile(path.join(directory(), name), 'utf8')); return row; }));
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export async function readAttendanceSlip(id) { return JSON.parse(await fs.readFile(file(id), 'utf8')); }
export async function deleteAttendanceSlip(id) { await fs.unlink(file(id)); }

// Exclusive creation reserves the number across workers, even after a slip is deleted.
export async function reserveSlipNumber() {
  const folder = path.join(directory(), '.numbers');
  await fs.mkdir(folder, { recursive: true });
  const numbers = await fs.readdir(folder);
  let next = numbers.reduce((max, name) => Math.max(max, Number(name) || 0), 0) + 1;
  if (!numbers.length) next += (await fs.readdir(directory())).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).length;
  for (;; next++) {
    try {
      await fs.writeFile(path.join(folder, String(next)), '', { flag: 'wx' });
      return next;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}
