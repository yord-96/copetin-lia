import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from '../src/services/webBridge.js';
import { teams, teamRoles } from '../src/utils/teamBooks.js';
import { getStateSnapshot, updateStateSnapshot } from '../server/storage/fileStateStore.js';

const file = path.resolve(process.env.APP_STATE_FILE || 'data/app-state.json');
if (!fs.statSync(file).isFile()) throw Error('No se encontró la base de datos.');
const {state,revision} = await getStateSnapshot();
if (!state?.users?.length) throw Error('Base sin usuarios. Revisa APP_STATE_FILE.');
const now = new Date().toISOString();
const credentials = [];
const accounts = [];
for (const username of ['manteleria','cristaleria','mobiliario']) {
  if (state.users.some(u=>u.username?.trim().toLowerCase()===username)) {
    console.log('Cuenta existente sin cambios:',username);
    continue;
  }
  const password = randomBytes(15).toString('base64url');
  const roleId = 'equipo_'+username;
  credentials.push(username+'    '+password);
  accounts.push({
    id:'usr-'+randomUUID(), fullName:teams[username], username,
    passwordHash:hashPassword(password), passwordChangedAt:now, mustChangePassword:false,
    roleId, roleIds:[roleId], role:teamRoles[roleId].label,
    permissions:{attendanceEnabled:true,calendarReadOnly:true,ordersReadOnly:true},
    companyAccess:['copetin'],status:'active',phone:'',isCurrentUser:false,createdAt:now,updatedAt:now
  });
}
if (accounts.length) {
  process.umask(0o077);
  const dir = fs.mkdtempSync(path.join(os.homedir(),'copetin-mesa-'));
  fs.copyFileSync(file,path.join(dir,'respaldo.json'));
  const access = path.join(dir,'accesos.txt');
  fs.writeFileSync(access,credentials.join('\n')+'\n',{mode:0o600,flag:'wx'});
  const result = await updateStateSnapshot(s=>{
    s.users.push(...accounts);
    return s;
  },revision,{cloneCollections:['users']});
  if (!result.ok) throw Error('No se pudo guardar. Verifica la revisión de la base.');
  console.log('Cuentas creadas:',accounts.length,'· Accesos privados en',access);
}
