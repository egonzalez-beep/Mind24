import assert from 'node:assert/strict';
import {
  activateEmployeePortal, authenticateEmployeePortal, getKioskEmployeeHistory, listKioskAttendanceClarifications,
  loadEmployeePortalAccount, requestKioskAttendanceClarification, resolveKioskAttendanceClarification,
  setKioskEmployeePortalAccess,
} from '../src/services/kioskEmployeePortal.service.js';

const orgA = { organizationId: 'org-a', timeZone: 'America/Mexico_City', organization: { name: 'Empresa A' } };
const orgB = { ...orgA, organizationId: 'org-b', organization: { name: 'Empresa B' } };
const now = new Date('2026-12-29T19:00:00Z');
const employees = [
  { id: 'a', fullName: 'Empleado A', code: '01', createdAt: new Date('2026-11-01T12:00:00Z'), clock: orgA },
  { id: 'b', fullName: 'Empleado B', code: '02', createdAt: new Date('2026-11-01T12:00:00Z'), clock: orgB },
];
const punches = [
  { id: 'pa', employeeId: 'a', type: 'CHECK_IN', recordedAt: new Date('2026-12-14T14:00:00Z') },
  { id: 'pc', employeeId: 'a', type: 'CHECK_OUT', recordedAt: new Date('2026-12-15T02:00:00Z'), originalRecordedAt: new Date('2026-12-13T23:00:00Z') },
  { id: 'pb', employeeId: 'b', type: 'CHECK_OUT', recordedAt: new Date('2026-12-14T18:00:00Z') },
];
// Otra persona del mismo reloj tampoco debe aparecer en el historial del titular.
employees.push({ ...employees[0], id: 'colleague', fullName: 'Colega local', code: '03' });
punches.push({ ...punches[0], id: 'other-local-punch', employeeId: 'colleague' });
const rows = [];
const accounts = [];
const orgOf = id => employees.find(row => row.id === id)?.clock.organizationId;
const pick = (row, select) => row && Object.fromEntries(Object.keys(select).map(key => [key, row[key]]));
const matches = (row, where) => Object.entries(where).every(([field, value]) => {
  if (field === 'organization') return value.empresaPortalEnabled === true && value.blocked === false;
  if (value && typeof value === 'object' && 'gt' in value) return row[field] > value.gt;
  if (value && typeof value === 'object' && 'not' in value) return row[field] !== value.not;
  return row[field] === value;
});
const updateAccount = (row, data) => Object.entries(data).forEach(([field, value]) => {
  row[field] = value && typeof value === 'object' && 'increment' in value ? row[field] + value.increment : value;
});
const db = {
  kioskEmployee: {
    async findFirst({ where, select }) {
      return pick(employees.find(row => row.id === where.id && row.clock.organizationId === where.clock.organizationId), select);
    },
  },
  employeePortalAccount: {
    async upsert({ where, create, update, select }) {
      let row = accounts.find(item => matches(item, where));
      if (row) updateAccount(row, update);
      else { row = { id: String(accounts.length + 1), credentialVersion: 1, ...create }; accounts.push(row); }
      return pick(row, select);
    },
    async findFirst({ where, select }) {
      const row = accounts.find(item => matches(item, where));
      const employee = employees.find(item => item.id === row?.kioskEmployeeId);
      return row && pick({ ...row, organization: employee?.clock.organization, kioskEmployee: employee }, select);
    },
    async updateMany({ where, data }) {
      const found = accounts.filter(row => matches(row, where));
      found.forEach(row => updateAccount(row, data));
      return { count: found.length };
    },
  },
  kioskPunch: {
    async findFirst({ where, select }) { return pick(punches.find(row => row.id === where.id && row.employeeId === where.employeeId), select); },
    async findMany({ where, select }) {
      return punches.filter(row => row.employeeId === where.employeeId && row.recordedAt >= where.recordedAt.gte && row.recordedAt < where.recordedAt.lt)
        .map(row => pick(row, select));
    },
  },
  kioskAttendanceClarification: {
    async findUnique({ where: { employeeId_requestId: key }, select }) {
      return pick(rows.find(row => row.employeeId === key.employeeId && row.requestId === key.requestId), select);
    },
    async create({ data, select }) {
      const row = { ...data, id: String(rows.length + 1), resolvedAt: null, resolution: null };
      rows.push(row);
      return pick(row, select);
    },
    async findMany({ where, select, take, skip }) {
      if (where.employee) {
        return rows.filter(row => orgOf(row.employeeId) === where.employee.clock.organizationId && (where.resolvedAt ? Boolean(row.resolvedAt) : !row.resolvedAt))
          .slice(skip, skip + take).map(row => ({ ...pick(row, select), employee: employees.find(employee => employee.id === row.employeeId) }));
      }
      return rows.filter(row => row.employeeId === where.employeeId && row.date >= where.date.gte && row.date <= where.date.lte).map(row => pick(row, select));
    },
    async updateMany({ where, data }) {
      const row = rows.find(row => row.id === where.id && !row.resolvedAt && orgOf(row.employeeId) === where.employee.clock.organizationId);
      if (row) Object.assign(row, data);
      return { count: Number(Boolean(row)) };
    },
  },
};

const password = 'Frase solo para pruebas';
await assert.rejects(setKioskEmployeePortalAccess('org-b', 'a', true, db, now), { code: 'NOT_FOUND' });
const old = await setKioskEmployeePortalAccess('org-a', 'a', true, db, now);
assert.match(old.userNumber, /^\d{9}$/);
assert.match(old.activationCode, /^\d{8}$/);
assert.notEqual(accounts[0].activationCodeHash, old.activationCode);
await assert.rejects(authenticateEmployeePortal(old.userNumber, old.activationCode, db), { code: 'INVALID_CREDENTIALS' });
await assert.rejects(activateEmployeePortal(old.userNumber, old.activationCode, password, db, new Date('2026-12-30T19:00:00Z')), { code: 'INVALID_CREDENTIALS' });
assert.equal(+old.activationExpiresAt, +now + 24 * 60 * 60 * 1000);
const justBeforeExpiry = new Date(+old.activationExpiresAt - 1);
const originalSession = await activateEmployeePortal(old.userNumber, old.activationCode, password, db, justBeforeExpiry);
await assert.rejects(activateEmployeePortal(old.userNumber, old.activationCode, password, db, now), { code: 'INVALID_CREDENTIALS' });
assert.deepEqual(await authenticateEmployeePortal(old.userNumber, password, db), originalSession);
const access = await setKioskEmployeePortalAccess('org-a', 'a', true, db, now);
assert.equal(access.userNumber, old.userNumber);
assert.equal(await loadEmployeePortalAccount(originalSession, db), undefined);
await assert.rejects(authenticateEmployeePortal(access.userNumber, password, db), { code: 'INVALID_CREDENTIALS' });
const currentSession = await activateEmployeePortal(access.userNumber, access.activationCode, password, db, now);
const account = await loadEmployeePortalAccount(currentSession, db);
const employee = account.kioskEmployee;
assert.equal(employee.id, 'a');
assert.equal(account.passwordHash, undefined);
const history = await getKioskEmployeeHistory(employee, undefined, db, now);
const historyDay = history.days.find(item => item.date === '2026-12-14');
assert.deepEqual(historyDay.punches.map(punch => [punch.id, punch.canRequest]), [['pa', true], ['pc', false]]);
assert.equal(historyDay.deadline, '2026-12-29');
assert.ok(history.previousEnd);

const input = { date: '2026-12-14', punchId: 'pa', requestId: '9a674dae-6158-46ef-94f7-3049c2d6ab9b', message: 'Me faltó registrar mi salida.' };
await assert.rejects(requestKioskAttendanceClarification(employee, { ...input, punchId: 'pb' }, db, now), { code: 'NOT_FOUND' });
await assert.rejects(requestKioskAttendanceClarification(employee, { ...input, punchId: 'pc' }, db, now), { code: 'VALIDATION_ERROR' });
await assert.rejects(requestKioskAttendanceClarification(employee, { ...input, punchId: 'other-local-punch' }, db, now), { code: 'NOT_FOUND' });
await assert.rejects(requestKioskAttendanceClarification(employee, input, db, new Date('2026-12-30T06:00:00Z')), { code: 'VALIDATION_ERROR' });
const request = await requestKioskAttendanceClarification(employee, input, db, now);
assert.deepEqual(await requestKioskAttendanceClarification(employee, input, db, now), request);
assert.equal(rows.length, 1);
assert.equal((await listKioskAttendanceClarifications('org-b', { page: 1, resolved: false }, db)).items.length, 0);
assert.equal((await listKioskAttendanceClarifications('org-a', { page: 1, resolved: false }, db)).items.length, 1);
await assert.rejects(resolveKioskAttendanceClarification({ id: 'admin-b', organizationId: 'org-b' }, request.id, 'Respuesta', db, now), { code: 'NOT_FOUND' });
await resolveKioskAttendanceClarification({ id: 'admin-a', organizationId: 'org-a' }, request.id, 'La salida fue revisada.', db, now);
assert.equal((await listKioskAttendanceClarifications('org-a', { page: 1, resolved: false }, db)).items.length, 0);
await assert.rejects(resolveKioskAttendanceClarification({ id: 'admin-a', organizationId: 'org-a' }, request.id, 'Respuesta repetida', db, now), { code: 'NOT_FOUND' });
const resolvedHistory = await getKioskEmployeeHistory(employee, undefined, db, now);
assert.equal(resolvedHistory.days.find(day => day.date === input.date).clarifications[0].resolution, 'La salida fue revisada.');
await setKioskEmployeePortalAccess('org-a', 'a', false, db);
assert.equal(await loadEmployeePortalAccount(currentSession, db), undefined);
console.log('Soy empleado: activación de un uso, contraseña, revocación, aislamiento, plazo, reintento y resolución OK (base simulada).');
