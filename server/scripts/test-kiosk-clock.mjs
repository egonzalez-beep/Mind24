import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exportKioskPeriodReport, exportKioskWeekPdf, kioskAttendanceReportModel, prepareKioskPeriodReport, prepareKioskWeekReport } from '../src/services/kioskClockReport.service.js';
import { deleteKioskPunchPhoto, getKioskPunchPhoto } from '../src/services/kioskPunchPhoto.service.js';
import {
  createKioskEmployee, getKioskClock, getKioskDailyAttendance, getKioskPunchLocation, getKioskPunchMapUrl, getPublicKioskContext, identifyKioskEmployee, recordKioskPunch,
  listKioskShifts, saveKioskShift, updateKioskEmployee, updateKioskEmployeeSchedule, updateKioskEmployeeShiftPlan, updateKioskEmployerIdentity, updateKioskPayrollCalendar,
} from '../src/services/kioskClock.service.js';
import { kioskAttendanceForDay, kioskMinuteLookup } from '../src/utils/kioskAttendance.util.js';

process.env.SESSION_SECRET = 'kiosk-test-secret';
const clocks = [
  { id: 'clock-a', organizationId: 'org-a', publicKey: 'Q'.repeat(32), timeZone: 'America/Mexico_City' },
  { id: 'clock-b', organizationId: 'org-b', publicKey: 'X'.repeat(32), timeZone: 'America/Mexico_City' },
];
const organizations = {
  'org-a': { name: 'Empresa Uno', blocked: false, empresaPortalEnabled: true },
  'org-b': { name: 'Empresa Dos', blocked: false, empresaPortalEnabled: true },
};
const employees = [];
const records = [];
const schedules = [];
const shifts = [];
const shiftModel = {
  async findMany({ where }) {
    const clockId = where.clockId ?? clocks.find(clock => clock.organizationId === where.clock.organizationId)?.id;
    return shifts.filter(shift => shift.clockId === clockId && (!where.id || where.id.in.includes(shift.id)));
  },
  async create({ data }) {
    const shift = { id: randomUUID(), ...data };
    shifts.push(shift);
    return shift;
  },
  async updateMany({ where, data }) {
    const shift = shifts.find(item => item.clockId === where.clockId && item.id === where.id);
    if (shift) Object.assign(shift, data);
    return { count: shift ? 1 : 0 };
  },
};

function uniqueEmployeeFields(data, ignoreId) {
  for (const field of ['code', 'punchKeyDigest']) {
    if (data[field] && employees.some((employee) =>
      employee.id !== ignoreId && employee.clockId === data.clockId && employee[field] === data[field])) {
      throw Object.assign(new Error('duplicate'), { code: 'P2002', meta: { target: ['clockId', field] } });
    }
  }
}

function punchFields(punch) {
  if (!punch) return null;
  const { ordinal, type, recordedAt } = punch;
  return { ordinal, type, recordedAt };
}

function matchingPunch({ where }) {
  return punchFields(records.filter((punch) => punch.employeeId === where.employeeId).at(-1));
}

const tx = {
  kioskShift: shiftModel,
  async $queryRaw(sql, id, organizationId) {
    assert.match(sql.join(''), /FOR UPDATE/);
    const employee = employees.find((item) => item.id === id);
    if (organizationId) {
      assert.match(sql.join(''), /clock\."organizationId"\s*=/);
      const clock = clocks.find((item) => item.id === employee?.clockId && item.organizationId === organizationId);
      return clock ? [{
        id: clock.id, timeZone: clock.timeZone, restDates: (employee.restDates ?? []).map(date => date.toISOString().slice(0, 10)),
      }] : [];
    }
    return employee ? [{
      punchKeyDigest: employee.punchKeyDigest,
      isActive: employee.isActive,
      requiresPunchPhoto: employee.requiresPunchPhoto,
      requiresPunchLocation: employee.requiresPunchLocation,
    }] : [];
  },
  kioskEmployeeSchedule: {
    async findFirst({ where: { employeeId, effectiveOn } }) {
      return schedules.filter((item) => item.employeeId === employeeId && (!effectiveOn || item.effectiveOn < effectiveOn.lt))
        .sort((a, b) => b.effectiveOn - a.effectiveOn)[0];
    },
    async findMany({ where: { employeeId, effectiveOn } }) {
      return schedules.filter(item => item.employeeId === employeeId && item.effectiveOn >= effectiveOn.gte);
    },
    async deleteMany({ where }) {
      const removed = await this.findMany({ where });
      for (const item of removed) schedules.splice(schedules.indexOf(item), 1);
    },
    async createMany({ data }) { schedules.push(...data); },
    async upsert({ where: { employeeId_effectiveOn: { employeeId, effectiveOn } }, create, update }) {
      const existing = schedules.find((item) => item.employeeId === employeeId && +item.effectiveOn === +effectiveOn);
      if (existing) return Object.assign(existing, update);
      schedules.push(create);
      return create;
    },
  },
  kioskEmployee: {
    async update({ where, data }) {
      return Object.assign(employees.find(item => item.id === where.id), data);
    },
  },
  kioskPunch: {
    findFirst: matchingPunch,
    async findUnique({ where }) {
      const { employeeId, requestId } = where.employeeId_requestId;
      const row = records.find((item) => item.employeeId === employeeId && item.requestId === requestId);
      return row ? { ...punchFields(row), photoStatus: row.photoStatus, locationStatus: row.locationStatus } : null;
    },
    async create({ data }) {
      records.push(data);
      return punchFields(data);
    },
  },
};
let transactions = Promise.resolve();
const db = {
  kioskShift: shiftModel,
  kioskClock: {
    async findFirst({ where, select }) {
      assert.deepEqual(where.organization, { blocked: false, empresaPortalEnabled: true });
      assert.deepEqual(select, { organization: { select: { name: true } } });
      const clock = clocks.find((item) => item.publicKey === where.publicKey);
      const organization = organizations[clock?.organizationId];
      return organization && !organization.blocked && organization.empresaPortalEnabled
        ? { organization: { name: organization.name } }
        : null;
    },
    async findUnique({ where, select }) {
      const clock = clocks.find((item) => item.organizationId === where.organizationId);
      if (!clock || !select?.employees) return clock;
      const fields = select.employees.select;
      return {
        ...clock,
        employees: employees.filter((item) => item.clockId === clock.id).map((item) => ({
          ...Object.fromEntries(Object.keys(fields).map((key) => [key, item[key]])),
          punches: [],
          schedules: schedules.filter((row) => row.employeeId === item.id)
            .sort((a, b) => b.effectiveOn - a.effectiveOn).slice(0, fields.schedules.take),
        })),
      };
    },
  },
  kioskEmployee: {
    async create({ data: { schedules: scheduleWrite, ...data }, select }) {
      uniqueEmployeeFields(data);
      assert.match(data.punchKeyDigest, /^[a-f0-9]{64}$/);
      const employee = { ...data, id: randomUUID(), isActive: true };
      employees.push(employee);
      for (const schedule of [scheduleWrite.create].flat()) schedules.push({ employeeId: employee.id, ...schedule });
      return Object.fromEntries(Object.keys(select).map((field) => [field, employee[field]]));
    },
    async findFirst({ where }) {
      if (where.clock.publicKey) {
        assert.deepEqual(where.clock.organization, { blocked: false, empresaPortalEnabled: true });
      }
      for (const employee of employees) {
        const clock = clocks.find((item) => item.id === employee.clockId);
        if (where.id && employee.id !== where.id) continue;
        if (where.clock.organizationId && clock.organizationId !== where.clock.organizationId) continue;
        if (where.clock.publicKey && clock.publicKey !== where.clock.publicKey) continue;
        if (where.isActive && !employee.isActive) continue;
        if (where.punchKeyDigest && employee.punchKeyDigest !== where.punchKeyDigest) continue;
        return { ...employee, clock };
      }
      return null;
    },
    async updateMany({ where, data }) {
      const match = await this.findFirst({ where });
      if (!match || (where.OR && match.punchKeyDigest === data.punchKeyDigest)) return { count: 0 };
      uniqueEmployeeFields({ ...data, clockId: match.clockId }, match.id);
      Object.assign(employees.find((item) => item.id === match.id), data);
      return { count: 1 };
    },
  },
  kioskPunch: { findFirst: matchingPunch },
  $transaction(operation, options) {
    assert.equal(options.isolationLevel, 'ReadCommitted');
    const next = transactions.then(() => operation(tx));
    transactions = next.catch(() => {});
    return next;
  },
};

const keySequence = (...values) => (max) => {
  assert.equal(max, 1_000_000);
  assert(values.length > 0);
  return values.shift();
};
const workSchedule = { start: '22:00', end: '06:00', weekdays: [1, 2, 3, 4, 7], toleranceMinutes: 5 };
const person = { code: '0007', fullName: 'Persona de prueba', workSchedule };
const nov24 = () => new Date('2026-11-25T02:00:00Z');
assert.deepEqual(await getPublicKioskContext({ publicKey: clocks[0].publicKey }, db), { organizationName: 'Empresa Uno' });
assert.deepEqual(await getPublicKioskContext({ publicKey: clocks[1].publicKey }, db), { organizationName: 'Empresa Dos' });
await assert.rejects(getPublicKioskContext({ publicKey: 'Z'.repeat(32) }, db), { code: 'NOT_FOUND' });
organizations['org-b'].blocked = true;
await assert.rejects(getPublicKioskContext({ publicKey: clocks[1].publicKey }, db), { code: 'NOT_FOUND' });
organizations['org-b'].blocked = false;
organizations['org-b'].empresaPortalEnabled = false;
await assert.rejects(getPublicKioskContext({ publicKey: clocks[1].publicKey }, db), { code: 'NOT_FOUND' });
organizations['org-b'].empresaPortalEnabled = true;
const created = await createKioskEmployee('org-a', person, db, keySequence(1234), nov24);
assert.equal(created.punchKey, '001234');
assert.equal(created.employee.code, '0007');
assert(!('punchKeyDigest' in created.employee));
assert(!('punchKey' in employees[0]));
await assert.rejects(createKioskEmployee('org-a', person, db, keySequence(1299)), { code: 'CONFLICT' });
const inspectionFields = { curp: 'TEST900101HDFABC01', jobCategory: 'Técnico de turno' };
const other = await createKioskEmployee('org-a', { ...person, code: '0008', ...inspectionFields }, db, keySequence(1234, 5678));
assert.equal(other.punchKey, '005678');
const readIdentity = async () => (await getKioskClock('org-a', db, nov24())).employees.find(row => row.id === other.employee.id);
assert.equal((await readIdentity()).curp, inspectionFields.curp);
await updateKioskEmployee('org-a', other.employee.id, { ...inspectionFields, code: '0008', fullName: person.fullName, jobCategory: 'Operación' }, db);
assert.equal((await readIdentity()).jobCategory, 'Operación');
await assert.rejects(updateKioskEmployee('org-b', other.employee.id, { code: '0008', fullName: person.fullName, curp: null }, db), { code: 'NOT_FOUND' });
const identified = await identifyKioskEmployee({ publicKey: clocks[0].publicKey, punchKey: other.punchKey }, db);
assert.doesNotMatch(JSON.stringify(identified), /curp|jobCategory|TEST900101HDFABC01|Operación/);
await updateKioskEmployee('org-a', other.employee.id, { code: '0008', fullName: person.fullName, curp: null, jobCategory: null }, db);
assert.equal((await readIdentity()).curp, null);
const external = await createKioskEmployee('org-b', person, db, keySequence(1234));
assert.equal(external.punchKey, '001234');
assert.notEqual(employees[0].punchKeyDigest, employees[2].punchKeyDigest);
await assert.rejects(updateKioskEmployee('org-b', created.employee.id, { renewKey: true }, db), { code: 'NOT_FOUND' });

const publicKey = clocks[0].publicKey;
const initialKey = { publicKey, punchKey: created.punchKey };
assert.deepEqual((await identifyKioskEmployee(initialKey, db)).actions, ['CHECK_IN']);
const renewed = await updateKioskEmployee('org-a', created.employee.id, { renewKey: true }, db, keySequence(1234, 5678, 42));
assert.equal(renewed.punchKey, '000042');
await assert.rejects(identifyKioskEmployee(initialKey, db), { code: 'INVALID_CREDENTIALS' });
const credentials = { publicKey, punchKey: renewed.punchKey };

function request(type, revision) {
  return { ...credentials, type, revision, requestId: randomUUID() };
}

assert.deepEqual((await identifyKioskEmployee(credentials, db)).actions, ['CHECK_IN']);
await assert.rejects(identifyKioskEmployee({ ...credentials, punchKey: '901234' }, db), { code: 'INVALID_CREDENTIALS' });
await assert.rejects(identifyKioskEmployee({ ...credentials, publicKey: 'X'.repeat(32) }, db), { code: 'INVALID_CREDENTIALS' });
await assert.rejects(recordKioskPunch(request('CHECK_OUT', 0), db), { code: 'INVALID_STATE' });

const start = request('CHECK_IN', 0);
const beforeMidnight = () => new Date('2026-11-25T04:30:00Z');
const [entered, replayed] = await Promise.all([
  recordKioskPunch(start, db, beforeMidnight),
  recordKioskPunch(start, db, beforeMidnight),
]);
assert.deepEqual(entered, replayed);
assert.equal(records.length, 1);
assert.equal(entered.recordedAt.toISOString(), '2026-11-25T04:30:00.000Z');

const mealTime = () => new Date('2026-11-25T05:50:00Z');
const simultaneous = await Promise.allSettled([
  recordKioskPunch(request('MEAL_OUT', 1), db, mealTime),
  recordKioskPunch(request('MEAL_OUT', 1), db, mealTime),
]);
assert.equal(simultaneous.filter((out) => out.status === 'fulfilled').length, 1);
assert.equal(simultaneous.find((out) => out.status === 'rejected').reason.code, 'INVALID_STATE');
assert.equal(records.length, 2);

assert.deepEqual((await identifyKioskEmployee(credentials, db)).actions, ['MEAL_IN']);
await recordKioskPunch(request('MEAL_IN', 2), db, () => new Date('2026-11-25T06:20:00Z'));
await recordKioskPunch(request('CHECK_OUT', 3), db, () => new Date('2026-11-25T12:30:00Z'));
assert.deepEqual((await identifyKioskEmployee(credentials, db)).actions, ['CHECK_IN']);
assert.deepEqual(records.map(({ ordinal }) => ordinal), [1, 2, 3, 4]);

await recordKioskPunch(request('CHECK_IN', 4), db);
await recordKioskPunch(request('CHECK_OUT', 5), db);
assert.deepEqual((await identifyKioskEmployee(credentials, db)).actions, ['CHECK_IN']);
const renewBeforeLock = {
  ...db,
  async $transaction(operation, options) {
    await updateKioskEmployee('org-a', created.employee.id, { renewKey: true }, db, keySequence(43));
    return db.$transaction(operation, options);
  },
};
await assert.rejects(recordKioskPunch(request('CHECK_IN', 6), renewBeforeLock), { code: 'INVALID_CREDENTIALS' });
assert.equal(records.length, 6);
const currentCredentials = { publicKey, punchKey: '000043' };
assert.deepEqual((await identifyKioskEmployee(currentCredentials, db)).actions, ['CHECK_IN']);
await updateKioskEmployee('org-a', created.employee.id, { isActive: false }, db);
await assert.rejects(identifyKioskEmployee(currentCredentials, db), { code: 'INVALID_CREDENTIALS' });
console.log('Reloj checador: alta, colisiones, renovación, acceso, aislamiento, reintentos y jornada nocturna OK (base simulada).');

const currentSchedule = async (personId, now) => (
  await getKioskClock('org-a', db, now)
).employees.find((employee) => employee.id === personId);
const employeeId = created.employee.id;
const original = await currentSchedule(employeeId, nov24());
assert.deepEqual(original.workSchedule, {
  effectiveOn: '2026-11-24', startMinute: 1320, endMinute: 360,
  toleranceMinutes: 5, weekdays: [1, 2, 3, 4, 7], endsNextDay: true, weekendHours: {},
});
assert.equal(original.upcomingWorkSchedule, null);
await assert.rejects(createKioskEmployee('org-a', { ...person, workSchedule: null }, db), { code: 'VALIDATION_ERROR' });
for (const invalid of [
  { ...workSchedule, end: workSchedule.start },
  { ...workSchedule, end: '19:00' },
  { ...workSchedule, start: '24:00' },
  { ...workSchedule, toleranceMinutes: -1 },
  { ...workSchedule, weekdays: [1, 1] },
  { ...workSchedule, weekdays: [] },
  { ...workSchedule, weekendHours: { 1: { start: '08:00', end: '13:00' } } },
  { ...workSchedule, weekendHours: { 6: { start: '08:00', end: '13:00' } } },
  { ...workSchedule, weekendHours: { 7: { start: '08:00', end: '08:00' } } },
]) {
  await assert.rejects(updateKioskEmployeeSchedule('org-a', employeeId, invalid, db, nov24), { code: 'VALIDATION_ERROR' });
}
await assert.rejects(updateKioskEmployeeSchedule('org-b', employeeId, workSchedule, db, nov24), { code: 'NOT_FOUND' });
await updateKioskEmployeeSchedule('org-a', employeeId, workSchedule, db, nov24);
assert.equal(schedules.filter((row) => row.employeeId === employeeId).length, 1);
await Promise.all([
  updateKioskEmployeeSchedule('org-a', employeeId, { ...workSchedule, start: '21:00' }, db, nov24),
  updateKioskEmployeeSchedule('org-a', employeeId, { ...workSchedule, start: '20:00' }, db, nov24),
]);
const pending = await currentSchedule(employeeId, new Date('2026-11-25T05:59:59Z'));
assert.deepEqual(pending.workSchedule, original.workSchedule);
assert.equal(pending.upcomingWorkSchedule.effectiveOn, '2026-11-25');
assert.equal(pending.upcomingWorkSchedule.startMinute, 1200);
assert.equal(schedules.filter((row) => row.employeeId === employeeId).length, 2);
const applied = await currentSchedule(employeeId, new Date('2026-11-25T06:00:00Z'));
assert.deepEqual(applied.workSchedule, pending.upcomingWorkSchedule);
assert.equal(applied.upcomingWorkSchedule, null);

employees.push({ id: 'legacy', clockId: 'clock-a' });
assert.equal((await currentSchedule('legacy', nov24())).workSchedule, null);
await updateKioskEmployeeSchedule('org-a', 'legacy', workSchedule, db, nov24);
const legacy = await currentSchedule('legacy', nov24());
assert.equal(legacy.workSchedule, null);
assert.equal(legacy.upcomingWorkSchedule.effectiveOn, '2026-11-25');
console.log('Horario esperado: alta, vigencia local, turnos nocturnos, personal existente y edición concurrente OK (base simulada).');

const weekendSchedule = {
  ...workSchedule,
  weekdays: [1, 2, 3, 4, 6, 7],
  weekendHours: {
    6: { start: '08:00', end: '13:00' },
    7: { start: '21:00', end: '04:30' },
  },
};
const weekendEmployee = (await createKioskEmployee(
  'org-a', { ...person, code: '0012', workSchedule: weekendSchedule }, db, keySequence(7654), nov24,
)).employee;
const expectedWeekend = { 6: { startMinute: 480, endMinute: 780 }, 7: { startMinute: 1260, endMinute: 270 } };
assert.deepEqual((await currentSchedule(weekendEmployee.id, nov24())).workSchedule.weekendHours, expectedWeekend);
await updateKioskEmployeeSchedule('org-a', weekendEmployee.id, weekendSchedule, db, nov24);
assert.equal((await currentSchedule(weekendEmployee.id, nov24())).upcomingWorkSchedule, null);
const { weekendHours: _weekendHours, ...oldClientSchedule } = weekendSchedule;
const compatibleEdit = await updateKioskEmployeeSchedule(
  'org-a', weekendEmployee.id, { ...oldClientSchedule, weekdays: [1, 2, 3, 4, 7] }, db, nov24,
);
assert.deepEqual(compatibleEdit.workSchedule.weekendHours, { 7: expectedWeekend[7] });
await updateKioskEmployeeSchedule('org-a', weekendEmployee.id, { ...weekendSchedule, weekendHours: {} }, db, nov24);
const editedWeekend = await currentSchedule(weekendEmployee.id, nov24());
assert.deepEqual(editedWeekend.workSchedule.weekendHours, expectedWeekend);
assert.deepEqual(editedWeekend.upcomingWorkSchedule.weekendHours, {});
console.log('Horario de fin de semana: sábado, domingo nocturno, días de descanso, edición e historial OK (base simulada).');

const dailyRoster = [
  { id: created.employee.id, code: created.employee.code, fullName: 'Turno nocturno', isActive: false, schedules: [] },
  { id: 'another', code: '0008', fullName: 'Sin checadas', isActive: true, schedules: [] },
  { id: 'disabled', code: '0009', fullName: 'Inactivo sin checadas', isActive: false, schedules: [] },
];
const morning = new Date('2026-11-25T15:00:00Z');
const dailyRecords = records.slice(0, 4);
const dailyDb = {
  kioskClock: { findUnique: db.kioskClock.findUnique },
  kioskEmployee: {
    async findMany({ where, select }) {
      assert.equal(where.clockId, 'clock-a');
      const { gte: start, lt: end, lte: now } = select.punches.where.recordedAt;
      const lastEffective = select.schedules.where.effectiveOn.lte;
      assert.ok(where.createdAt.lt <= end);
      return dailyRoster.filter((employee) => !employee.createdAt || employee.createdAt < where.createdAt.lt).map((employee) => ({
        ...employee,
        schedules: employee.schedules.filter((row) => row.effectiveOn <= lastEffective)
          .sort((a, b) => b.effectiveOn - a.effectiveOn).slice(0, select.schedules.take),
        punches: dailyRecords.filter((punch) =>
          punch.employeeId === employee.id && punch.recordedAt >= start && punch.recordedAt < end && punch.recordedAt <= now,
        ).map(punchFields),
      }));
    },
  },
  async $queryRaw(sql, start, clockId) {
    assert.match(sql.join(''), /JOIN LATERAL/);
    assert.equal(clockId, 'clock-a');
    return dailyRoster.flatMap((employee) => {
      const last = dailyRecords.filter((punch) => punch.employeeId === employee.id && punch.recordedAt < start).at(-1);
      return last && last.type !== 'CHECK_OUT' ? [{ id: employee.id, type: last.type }] : [];
    });
  },
};
const yesterday = await getKioskDailyAttendance('org-a', '2026-11-24', dailyDb, morning);
assert.equal(yesterday.date, '2026-11-24');
assert.equal(yesterday.today, '2026-11-25');
assert.deepEqual(yesterday.people.map(({ status }) => status), ['MEAL', 'NO_PUNCHES']);
assert.equal(yesterday.people[0].carriedIn, false);
assert.deepEqual(yesterday.people[0].punches.map(({ type }) => type), ['CHECK_IN', 'MEAL_OUT']);
const today = await getKioskDailyAttendance('org-a', undefined, dailyDb, morning);
assert.equal(today.date, '2026-11-25');
assert.equal(today.people[0].carriedIn, true);
assert.equal(today.people[0].status, 'OUT');
assert.deepEqual(today.people[0].punches.map(({ type }) => type), ['MEAL_IN', 'CHECK_OUT']);
await assert.rejects(getKioskDailyAttendance('org-a', '2026-11-26', dailyDb, morning), { code: 'VALIDATION_ERROR' });
await assert.rejects(getKioskDailyAttendance('org-a', '2026-02-31', dailyDb, morning), { code: 'VALIDATION_ERROR' });
await assert.rejects(getKioskDailyAttendance('unknown', undefined, dailyDb, morning), { code: 'NOT_FOUND' });
console.log('Asistencia diaria: cambio de día local, turno abierto al cierre, histórico de inactivos y fechas inválidas OK (base simulada).');

const rosterDay = (id, versions, createdAt = '2026-11-01T15:00:00Z') =>
  dailyRoster.push({ id, code: id, fullName: id, isActive: true, createdAt: new Date(createdAt), schedules: versions });
const daySchedule = {
  effectiveOn: new Date('2026-11-01'), startMinute: 480, endMinute: 1020,
  toleranceMinutes: 10, weekdayMask: 31, weekendHours: {},
};
const nightSchedule = { ...daySchedule, startMinute: 1320, endMinute: 360, weekdayMask: 127 };
rosterDay('on-time', [daySchedule]);
rosterDay('early-exit', [daySchedule]);
rosterDay('late', [daySchedule, { ...daySchedule, effectiveOn: new Date('2026-11-26'), startMinute: 540 }]);
rosterDay('absent', [daySchedule]);
rosterDay('no-schedule', []);
rosterDay('upcoming-schedule', [{ ...daySchedule, effectiveOn: new Date('2026-11-25') }]);
rosterDay('new-employee', [daySchedule], '2026-11-24T15:00:00Z');
rosterDay('night', [nightSchedule]);
rosterDay('late-night-entry', [nightSchedule]);
rosterDay('weekend', [{ ...daySchedule, weekdayMask: 63, weekendHours: { 6: { startMinute: 480, endMinute: 780 } } }]);
function attendancePunches(id, events) {
  for (const [index, [type, time]] of events.entries()) {
    dailyRecords.push({ employeeId: id, type, recordedAt: new Date(time), ordinal: index + 1 });
  }
}
attendancePunches('on-time', [
  ['CHECK_IN', '2026-11-24T14:10:00.000Z'], ['CHECK_OUT', '2026-11-24T23:00:00Z'],
]);
attendancePunches('early-exit', [
  ['CHECK_IN', '2026-11-24T14:00:00.000Z'], ['CHECK_OUT', '2026-11-24T22:50:00Z'],
]);
attendancePunches('late', [
  ['CHECK_IN', '2026-11-24T14:10:00.001Z'], ['MEAL_OUT', '2026-11-24T20:00:00Z'],
]);
attendancePunches('night', [
  ['CHECK_IN', '2026-11-25T04:00:00Z'], ['MEAL_OUT', '2026-11-25T05:00:00Z'],
  ['MEAL_IN', '2026-11-25T06:00:00Z'], ['CHECK_OUT', '2026-11-25T12:08:00Z'],
  ['CHECK_IN', '2026-11-26T04:00:00Z'], ['CHECK_OUT', '2026-11-26T12:00:00Z'],
]);
attendancePunches('late-night-entry', [
  ['CHECK_IN', '2026-11-25T07:00:00Z'], ['CHECK_OUT', '2026-11-25T12:00:00Z'],
]);
const findDay = (result, id) => result.people.find((entry) => entry.id === id);
const dayBeforeEnd = await getKioskDailyAttendance('org-a', '2026-11-24', dailyDb, new Date('2026-11-24T22:59:59Z'));
assert.deepEqual(findDay(dayBeforeEnd, 'absent').attendance.flags, []);
assert.deepEqual(findDay(dayBeforeEnd, 'early-exit').attendance.flags, ['ON_TIME']);
assert.deepEqual(findDay(dayBeforeEnd, 'late').attendance.flags, ['LATE']);
assert.equal(findDay(dayBeforeEnd, 'late').attendance.lateMinutes, 0);
const overnightStillOpen = await getKioskDailyAttendance('org-a', '2026-11-24', dailyDb, new Date('2026-11-25T06:30:00Z'));
assert.deepEqual(findDay(overnightStillOpen, 'night').attendance.flags, ['ON_TIME']);
const done = await getKioskDailyAttendance('org-a', '2026-11-24', dailyDb, new Date('2026-11-26T16:00:00Z'));
assert.deepEqual(findDay(done, 'on-time').attendance.flags, ['ON_TIME', 'COMPLETED']);
assert.deepEqual(findDay(done, 'early-exit').attendance.flags, ['ON_TIME', 'EARLY_EXIT']);
assert.equal(findDay(done, 'early-exit').attendance.earlyExitMinutes, 10);
assert.deepEqual(findDay(done, 'late').attendance.flags, ['LATE', 'INCOMPLETE']);
assert.deepEqual(findDay(done, 'absent').attendance.flags, ['ABSENT']);
assert.equal(findDay(done, 'no-schedule').attendance.kind, 'UNSCHEDULED');
assert.equal(findDay(done, 'no-schedule').attendance.scheduleStartsOn, undefined);
assert.equal(findDay(done, 'upcoming-schedule').attendance.kind, 'UNSCHEDULED');
assert.equal(findDay(done, 'upcoming-schedule').attendance.scheduleStartsOn, '2026-11-25');
assert.deepEqual(findDay(done, 'upcoming-schedule').attendance.flags, []);
assert.equal(findDay(done, 'new-employee').attendance.kind, 'BEFORE_ENROLLMENT');
assert.deepEqual(findDay(done, 'night').attendance.flags, ['ON_TIME', 'COMPLETED', 'LATE_EXIT']);
assert.deepEqual(findDay(done, 'night').attendance.punches.map(({ ordinal }) => ordinal), [1, 2, 3, 4]);
assert.deepEqual(findDay(done, 'late-night-entry').attendance.flags, ['LATE']);
assert.equal(findDay(done, 'late-night-entry').attendance.lateMinutes, 170);
const following = await getKioskDailyAttendance('org-a', '2026-11-25', dailyDb, new Date('2026-11-26T16:00:00Z'));
assert.equal(findDay(following, 'upcoming-schedule').attendance.kind, 'PLANNED');
assert.deepEqual(findDay(following, 'upcoming-schedule').attendance.flags, ['ABSENT']);
assert.deepEqual(findDay(following, 'night').attendance.punches.map(({ ordinal }) => ordinal), [5, 6]);
assert.deepEqual(findDay(following, 'late-night-entry').attendance.punches, []);
const saturday = await getKioskDailyAttendance('org-a', '2026-11-28', dailyDb, new Date('2026-11-28T19:00:00Z'));
assert.equal(findDay(saturday, 'weekend').attendance.endAt.toISOString(), '2026-11-28T19:00:00.000Z');
assert.deepEqual(findDay(saturday, 'weekend').attendance.flags, ['ABSENT']);
const sunday = await getKioskDailyAttendance('org-a', '2026-11-29', dailyDb, new Date('2026-11-29T19:00:00Z'));
assert.equal(findDay(sunday, 'weekend').attendance.kind, 'REST');
assert.deepEqual(findDay(sunday, 'weekend').attendance.flags, []);
console.log('Incidencias: tolerancia exacta, alta, descanso, horario histórico, sábado especial y turnos nocturnos OK.');

const reportNow = new Date('2026-03-10T12:00:00Z');
const reportDaySchedule = { ...daySchedule, effectiveOn: new Date('2026-03-01'), weekdayMask: 65 };
const reportPunches = (...events) => events.map(([type, recordedAt], index) => ({
  type, recordedAt: new Date(recordedAt), ordinal: index + 1,
}));
let reportEmployees = [{
  fullName: 'Ana <Prueba>', code: '0001', isActive: false, createdAt: new Date('2026-03-01T12:00:00Z'), schedules: [],
  punches: reportPunches(['CHECK_IN', '2026-03-08T06:50:00Z'], ['CHECK_OUT', '2026-03-08T07:10:00Z']),
}, {
  fullName: 'Carlos fin de semana', code: '0002', isActive: true, createdAt: new Date('2026-03-07T14:00:00Z'),
  schedules: [{ ...reportDaySchedule, startMinute: 1320, endMinute: 360, weekdayMask: 64 }],
  punches: reportPunches(['CHECK_IN', '2026-03-09T02:00:00Z'], ['CHECK_OUT', '2026-03-09T10:07:00Z']),
}, {
  fullName: 'Daniela comida', code: '0003', isActive: true, createdAt: new Date('2026-03-01T12:00:00Z'),
  schedules: [reportDaySchedule],
  punches: reportPunches(
    ['CHECK_IN', '2026-03-02T13:00:00Z'], ['MEAL_OUT', '2026-03-02T18:00:00Z'],
    ['MEAL_IN', '2026-03-02T18:30:00Z'], ['CHECK_OUT', '2026-03-02T22:00:00Z'],
  ),
}];
const reportEvidence = reportEmployees[1].punches[1];
reportEmployees.forEach(employee => {
  employee.id = 'report-' + employee.code;
  employee.punches.forEach(punch => { punch.id = employee.id + '-' + punch.ordinal; });
});
reportEvidence.originalRecordedAt = new Date('2026-03-09T10:09:00Z');
reportEvidence.photoStatus = 'CAPTURED';
reportEvidence.photo = { jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) };
reportEmployees[1].attendanceAdjustments = [{
  action: 'EDIT_PUNCH', isCatalogReason: true, reason: 'Falla de conexión <tableta>',
  changes: [{ ordinal: reportEvidence.ordinal, recordedAt: reportEvidence.recordedAt.toISOString() }],
}];
reportEmployees[0].punches[0].photoStatus = 'CAPTURED';
reportEmployees[0].punches[1].photoStatus = 'DELETED';
let photoBudgetOverride;
let reportPhotoLoads = 0;
let reportPreflights = 0;
const reportEmployer = {};
const reportIdentities = new Map();
const reportDb = {
  async $queryRaw(strings, pairs, organizationId, limit) {
    assert.match(strings.join(''), /octet_length/);
    assert.equal(organizationId, 'org-report');
    assert.equal(limit, 251);
    reportPreflights++;
    const selection = new Map(JSON.parse(pairs).map(({ punchId, employeeId }) => [punchId, employeeId]));
    const rows = reportEmployees.flatMap(employee => employee.punches.filter(punch =>
      punch.photo?.jpeg && selection.get(punch.id) === employee.id));
    return [photoBudgetOverride ?? { count: rows.length, bytes: rows.reduce((sum, punch) => sum + punch.photo.jpeg.length, 0), ids: rows.map(punch => punch.id) }];
  },
  kioskPunchPhoto: {
    async findMany({ where }) {
      reportPhotoLoads++;
      const selection = new Map(where.OR.map(({ punchId, punch }) => [punchId, punch.employeeId]));
      assert.equal(where.punch.employee.clock.organizationId, 'org-report');
      return reportEmployees.flatMap(employee => employee.punches
        .filter(punch => punch.photo?.jpeg && selection.get(punch.id) === employee.id)
        .map(punch => ({ punchId: punch.id, jpeg: punch.photo.jpeg })));
    },
  },
  kioskAttendancePeriod: { findFirst: async () => null },
  kioskClock: {
    async updateMany({ where, data }) {
      const clock = where.organizationId === 'org-report' ? reportEmployer
        : clocks.find(({ organizationId }) => organizationId === where.organizationId);
      if (!clock) return { count: 0 };
      Object.assign(clock, data);
      return { count: 1 };
    },
    async findUnique({ where }) {
      return where.organizationId === 'org-report'
        ? { ...reportEmployer, id: 'clock-report', timeZone: 'America/New_York', payrollWeekEnd: 3, organization: { name: 'Empresa & equipo' } }
        : null;
    },
  },
  kioskEmployee: {
    async count({ where }) {
      assert.equal(where.clockId, 'clock-report');
      return reportEmployees.filter(employee => where.id.in.includes(employee.id)).length;
    },
    async findMany({ where, select }) {
      assert.equal(where.clockId, 'clock-report');
      if (select.curp) {
        assert.deepEqual(select, { id: true, curp: true, jobCategory: true });
        return where.id.in.map(id => ({ id, ...reportIdentities.get(id) }));
      }
      assert.equal(select.jobCategory, undefined);
      const { gte, lt, lte } = select.punches.where.recordedAt;
      const { id, photo, photoStatus, ...punchFields } = select.punches.select;
      assert.deepEqual(Object.keys(punchFields), ['type', 'recordedAt', 'ordinal', 'originalRecordedAt', 'isManual']);
      assert.equal(photo, undefined);
      assert.equal(id, photoStatus);
      assert.deepEqual(Object.keys(select.attendanceAdjustments.select), [
        'date', 'action', 'incident', 'reason', 'isCatalogReason', 'overtimeMinutes', 'overtimeRevision', 'changes',
      ]);
      assert.equal(select.punchKeyDigest, undefined);
      return reportEmployees.filter(employee => !where.id || where.id.in.includes(employee.id)).map((employee) => ({
        ...employee,
        punches: employee.punches.filter(({ recordedAt }) => recordedAt >= gte && recordedAt < lt && recordedAt <= lte),
      }));
    },
  },
};
const report = await prepareKioskWeekReport('org-report', '2026-03-08', reportDb, reportNow);
assert.equal(report.filename, 'mind24-checadas-2026-03-02.pdf');
assert.match(report.html, /Empresa &amp; equipo/);
assert.match(report.html, /Ana &lt;Prueba&gt;/);
assert.match(report.html, /01:50/);
assert.match(report.html, /03:10/);
assert.doesNotMatch(report.html, /GMT[+-]|01:50:00|03:10:00/);
assert.match(report.html, /<th scope="col">Entrada<\/th><th scope="col">Salida<\/th>/);
assert.match(report.html, /Registrada 2026-03-09 06:09<\/div><div>Ajustada 2026-03-09 06:07<\/div><div>Motivo del ajuste: Falla de conexión &lt;tableta&gt;/);
assert.doesNotMatch(report.html, /data:image\/jpeg|Evidencia fotográfica/);
const withPhotos = await prepareKioskWeekReport('org-report', '2026-03-08', reportDb, reportNow, { includePhotos: true });
const nightPhotos = withPhotos.people.find(({ code }) => code === '0002').days.find(({ dateKey }) => dateKey === '2026-03-08').photos;
assert.deepEqual(nightPhotos, [{ label: 'Salida · 06:09 (+1 día)', jpegBase64: '/9j/2Q==' }]);
assert.equal((withPhotos.html.match(/data:image\/jpeg/g) || []).length, 1);
assert.match(withPhotos.html, /Sin fotos disponibles en la semana/);
const followingWithPhotos = await prepareKioskWeekReport('org-report', '2026-03-09', reportDb, reportNow, { includePhotos: true });
assert.doesNotMatch(followingWithPhotos.html, /data:image\/jpeg/);
assert.match(report.html, /<th scope="col" class="overtime-column">Tiempo extra<\/th><th scope="col">Comida<\/th>/);
const mealDay = report.people.find((person) => person.code === '0003').days.find((day) => day.dateKey === '2026-03-02');
assert.deepEqual(mealDay.cells.entry, ['08:00']);
assert.deepEqual(mealDay.cells.exit, ['17:00']);
assert.deepEqual(mealDay.cells.meal, ['Salida 13:00', 'Regreso 13:30']);
assert.equal(mealDay.workedMinutes, 510);
assert.equal(mealDay.ordinaryMinutes, 510);
const inspection = {
  mode: 'range', from: '2026-03-02', to: '2026-03-02', employeeIds: ['report-0003'],
  inspection: true, issuedBy: 'Emisor simulado',
};
await assert.rejects(prepareKioskPeriodReport('org-report', { ...inspection, format: 'pdf' }, reportDb, reportNow), error => {
  assert.deepEqual(error.details.inspection, {
    employer: ['Nombre legal o razón social', 'RFC o registro patronal'],
    employees: [{ name: 'Daniela comida', code: '0003', missing: ['CURP', 'Puesto o categoría'] }],
  });
  return true;
});
const employer = { employerLegalName: 'Patrón & Prueba', employerRfc: 'SIM901210AB1', employerRegistration: 'REG-TEST-01' };
await assert.rejects(updateKioskEmployerIdentity('other-org', employer, reportDb), { code: 'NOT_FOUND' });
await updateKioskEmployerIdentity('org-report', employer, reportDb);
reportIdentities.set('report-0003', inspectionFields);
const foodEmployee = reportEmployees[2];
const adjustment = {
  date: new Date(inspection.from), action: 'SET_OVERTIME', overtimeRevision: 1,
  overtimeMinutes: 60, reason: 'Apoyo de turno',
};
foodEmployee.attendanceAdjustments = [adjustment];
for (const extra of [60, 540]) {
  adjustment.overtimeMinutes = extra;
  for (const enabled of [false, true]) {
    const options = { ...inspection, inspection: enabled };
    const { html } = await prepareKioskPeriodReport('org-report', { ...options, format: 'pdf' }, reportDb, reportNow);
    const { buffer } = await prepareKioskPeriodReport('org-report', { ...options, format: 'csv' }, reportDb, reportNow);
    const csv = buffer.toString();
    assert.match(html, /8 h 30 min/);
    assert.ok(html.includes(extra === 60 ? '1 h 00 min' : '9 h 00 min'));
    assert.ok(csv.includes('"510",""'));
    assert.ok(csv.includes('"'+extra+'","Apoyo de turno"'));
    if (extra === 60) {
      assert.match(html, /Ordinario: 7 h 30 min/);
      assert.match(csv, /"450",""/);
    } else {
      assert.match(html, /Desglose por revisar/);
      assert.doesNotMatch(html, /Ordinario:/);
      assert.match(csv, /"","El tiempo extra registrado supera el tiempo trabajado"/);
    }
    for (const value of [...Object.values(employer), ...Object.values(inspectionFields), inspection.issuedBy]) {
      assert.equal(html.includes(value.replace('&', '&amp;')), enabled);
      assert.equal(csv.includes(value), enabled);
    }
  }
}
delete foodEmployee.attendanceAdjustments;
assert.match(report.html, /Jornada cumplida/);
assert.match(report.html, /Falta/);
assert.match(report.html, /8 h 30 min/);
assert.deepEqual(report.summary, { collaborators: 3, punctualityPct: 75, expectedCoveragePct: 75, lateDays: 0 });
const nextReport = await prepareKioskWeekReport('org-report', '2026-03-09', reportDb, reportNow);
assert.doesNotMatch(nextReport.html, /06:07|<th scope="col">Comida<\/th>/);
assert.doesNotMatch(report.html, /punchKey|publicKey/);
assert.deepEqual(await updateKioskPayrollCalendar('org-a', 3, reportDb), { payrollWeekEnd: 3 });
assert.equal(clocks[1].payrollWeekEnd, undefined);
assert.deepEqual(await updateKioskPayrollCalendar('org-a', null, reportDb), { payrollWeekEnd: null });
await assert.rejects(updateKioskPayrollCalendar('org-a', 8, reportDb), { code: 'VALIDATION_ERROR' });
await assert.rejects(updateKioskPayrollCalendar('other-org', 3, reportDb), { code: 'NOT_FOUND' });
const payroll = { mode: 'payroll', date: '2026-03-04', format: 'csv' };
const closed = await prepareKioskPeriodReport('org-report', payroll, reportDb, reportNow);
assert.equal(closed.filename, 'mind24-checadas-2026-02-26-2026-03-04.csv');
assert.match(closed.buffer.toString(), /"0003","Daniela comida","2026-03-02".*"510"/);
assert.doesNotMatch(closed.buffer.toString(), /2026-03-05|data:image/);
const ongoing = await prepareKioskPeriodReport('org-report', { ...payroll, date: '2026-03-05' }, reportDb, reportNow);
assert.equal(ongoing.filename, 'mind24-checadas-2026-03-05-2026-03-10.csv');
const overnightPeriod = { mode: 'range', from: '2026-03-08', to: '2026-03-08' };
const overnight = await prepareKioskPeriodReport('org-report', { ...overnightPeriod, format: 'pdf', includePhotos: true }, reportDb, reportNow);
assert.match(overnight.html, /Reporte de asistencia y puntualidad/);
assert.match(overnight.html, /Salida · 06:09 \(\+1 día\)/);
const nextDay = await prepareKioskPeriodReport('org-report',
  { mode: 'range', from: '2026-03-09', to: '2026-03-09', format: 'csv' }, reportDb, reportNow);
assert.doesNotMatch(nextDay.buffer.toString(), /06:07|06:09/);
const formulaName = reportEmployees[0].fullName;
reportEmployees[0].fullName = '=1+1, "Prueba"';
const escapedCsv = await prepareKioskPeriodReport('org-report', { ...overnightPeriod, format: 'csv' }, reportDb, reportNow);
assert.ok(escapedCsv.buffer.toString().includes('"\'=1+1, ""Prueba"""'));
reportEmployees[0].fullName = formulaName;
const one = await prepareKioskPeriodReport('org-report', {
  ...overnightPeriod, format: 'csv', employeeIds: ['report-0001'],
}, reportDb, reportNow);
assert.match(one.buffer.toString(), /Ana <Prueba>/); // Inactiva, con historial.
assert.doesNotMatch(one.buffer.toString(), /Carlos|Daniela/);
const group = await prepareKioskWeekReport('org-report', '2026-03-08', reportDb, reportNow, {
  employeeIds: ['report-0001', 'report-0002'], includePhotos: true,
});
assert.deepEqual(group.people.map(person => person.code), ['0001', '0002']);
assert.equal(group.summary.collaborators, 2);
assert.match(group.html, /data:image\/jpeg/);
await assert.rejects(prepareKioskPeriodReport('org-report', {
  ...overnightPeriod, format: 'csv', employeeIds: ['report-0001', 'foreign'],
}, reportDb, reportNow), /no pertenecen/);

for (const format of ['csv', 'pdf']) {
  await prepareKioskPeriodReport('org-report', { mode: 'range', from: '2026-01-10', to: '2026-03-10', format }, reportDb, reportNow);
  await assert.rejects(prepareKioskPeriodReport('org-report', {
    mode: 'range', from: '2026-01-09', to: '2026-03-10', format,
  }, reportDb, reportNow), /60 días/);
}
const pdfPhotos = { ...overnightPeriod, format: 'pdf', includePhotos: true };
await prepareKioskPeriodReport('org-report', { ...pdfPhotos, from: '2026-02-09', to: '2026-03-10' }, reportDb, reportNow);
const preflightsBefore = reportPreflights;
await assert.rejects(prepareKioskPeriodReport('org-report', {
  ...pdfPhotos, from: '2026-02-08', to: '2026-03-10',
}, reportDb, reportNow), /30 días/);
assert.equal(reportPreflights, preflightsBefore);
photoBudgetOverride = { count: 250, bytes: 25 * 1024 * 1024, ids: [reportEvidence.id] };
await prepareKioskPeriodReport('org-report', pdfPhotos, reportDb, reportNow);
const binaryLoadsBefore = reportPhotoLoads;
let renderCalls = 0;
const renderPdf = async () => { renderCalls++; return Buffer.from('PDF'); };
photoBudgetOverride = { count: 251, bytes: 100, ids: [] };
await assert.rejects(exportKioskPeriodReport('org-report', pdfPhotos, reportDb, reportNow, renderPdf), /250 fotos/);
await assert.rejects(exportKioskWeekPdf('org-report', '2026-03-08', { includePhotos: true }, reportDb, reportNow, renderPdf), /250 fotos/);
photoBudgetOverride = { count: 250, bytes: 25 * 1024 * 1024 + 1, ids: [] };
await assert.rejects(exportKioskPeriodReport('org-report', pdfPhotos, reportDb, reportNow, renderPdf), /25 MiB/);
assert.equal(reportPhotoLoads, binaryLoadsBefore);
assert.equal(renderCalls, 0);
photoBudgetOverride = undefined;
const pdfPeriod = { ...overnightPeriod, format: 'pdf' };
let unlock;
let startedRender;
const renderStarted = new Promise(resolve => { startedRender = resolve; });
const active = exportKioskPeriodReport('org-report', pdfPeriod, reportDb, reportNow, async () => {
  startedRender();
  return new Promise(resolve => { unlock = resolve; });
});
await renderStarted;
await assert.rejects(exportKioskWeekPdf('org-report', '2026-03-08', {}, reportDb, reportNow, renderPdf), { code: 'RATE_LIMIT' });
await assert.rejects(exportKioskPeriodReport('otra', pdfPeriod, reportDb, reportNow, renderPdf), { code: 'RATE_LIMIT' });
await exportKioskPeriodReport('org-report', { ...pdfPeriod, format: 'csv' }, reportDb, reportNow);
unlock(Buffer.from('PDF'));
await active;
await assert.rejects(exportKioskPeriodReport('org-report', pdfPeriod, reportDb, reportNow, async () => { throw new Error('Chromium'); }), /Chromium/);
await exportKioskWeekPdf('org-report', '2026-03-08', {}, reportDb, reportNow, renderPdf);
const snapshot = await kioskAttendanceReportModel('org-report', { mode: 'week', date: '2026-03-08' }, reportDb, reportNow, {
  useClosed: false, captureEvidence: true,
});
const closedDb = { ...reportDb, kioskAttendancePeriod: { findFirst: async () => ({ snapshot }) } };
const selectedClosed = await prepareKioskWeekReport('org-report', '2026-03-08', closedDb, reportNow, {
  employeeIds: ['report-0001', 'report-0002'], includePhotos: true,
});
assert.deepEqual(selectedClosed.summary, group.summary);
assert.deepEqual(selectedClosed.people.map(person => person.employeeId), ['report-0001', 'report-0002']);
assert.match(selectedClosed.html, /data:image\/jpeg/);
assert.doesNotMatch(selectedClosed.html, /Daniela|<th scope="col">Comida/);
console.log('Exportación protegida: máximos inclusivos, cupos, binarios diferidos y selección de colaboradores OK (base simulada).');
await assert.rejects(prepareKioskPeriodReport('other-org', payroll, reportDb, reportNow), { code: 'NOT_FOUND' });
for (const [from, to] of [['2026-02-31', '2026-03-02'], ['2026-03-08', '2026-03-02'], ['2026-03-08', '2026-03-11']]) {
  await assert.rejects(prepareKioskPeriodReport('org-report', { mode: 'range', from, to, format: 'csv' }, reportDb, reportNow), { code: 'VALIDATION_ERROR' });
}
console.log('Exportación por periodo: cierre miércoles, fechas exactas, CSV, PDF y evidencia nocturna OK (base simulada).');
reportEmployees = [];
const emptyReport = await prepareKioskWeekReport('org-report', '2026-03-02', reportDb, reportNow);
assert.match(emptyReport.html, /No hay colaboradores para esta semana/);
await assert.rejects(prepareKioskWeekReport('org-report', '2026-02-31', reportDb, reportNow), { code: 'VALIDATION_ERROR' });
await assert.rejects(prepareKioskWeekReport('org-report', '2026-03-16', reportDb, reportNow), { code: 'VALIDATION_ERROR' });
await assert.rejects(prepareKioskWeekReport('other-org', '2026-03-02', reportDb, reportNow), { code: 'NOT_FOUND' });
console.log('Exportación semanal: organización, horario de verano, cierre nocturno sin duplicar, comida, indicadores, escape y semana vacía OK (base simulada).');

// Cabecera JPEG acotada y datos de prueba para ejercitar la persistencia, sin una foto de una persona.
const jpeg = Buffer.from('ffd8ffc0000b080004000401011100ffda0008010100003f002affd9', 'hex');
const photo = jpeg.toString('base64');
const photoEmployee = await createKioskEmployee('org-a', {
  ...person, code: 'PHOTO1', requiresPunchPhoto: true,
}, db, keySequence(997), nov24);
const photoCredentials = { publicKey, punchKey: photoEmployee.punchKey };
const photoRequest = (type, revision) => ({ ...photoCredentials, type, revision, requestId: randomUUID() });
assert.equal(created.employee.requiresPunchPhoto, false);
assert.equal(photoEmployee.employee.requiresPunchPhoto, true);
assert.deepEqual((await identifyKioskEmployee(photoCredentials, db)).photoActions, ['CHECK_IN']);
const photoEntry = photoRequest('CHECK_IN', 0);
await assert.rejects(recordKioskPunch(photoEntry, db, beforeMidnight), { code: 'VALIDATION_ERROR' });
await assert.rejects(recordKioskPunch({ ...photoEntry, photo: '/9j//9k=' }, db, beforeMidnight), { code: 'VALIDATION_ERROR' });
const entryResults = await Promise.all([
  recordKioskPunch({ ...photoEntry, photo }, db, beforeMidnight),
  recordKioskPunch({ ...photoEntry, photo }, db, beforeMidnight),
]);
assert.deepEqual(entryResults[0], entryResults[1]);
assert(!('photo' in entryResults[0]));
const photoRows = () => records.filter((row) => row.employeeId === photoEmployee.employee.id);
assert.equal(photoRows().length, 1);
assert.equal(photoRows()[0].photoStatus, 'CAPTURED');
assert.deepEqual(photoRows()[0].photo.create.jpeg, jpeg);
assert.deepEqual(photoRows()[0].photo.create, { jpeg });
assert.deepEqual((await identifyKioskEmployee(photoCredentials, db)).photoActions, ['CHECK_OUT']);
await recordKioskPunch({ ...photoRequest('MEAL_OUT', 1), photo }, db, mealTime);
await recordKioskPunch(photoRequest('MEAL_IN', 2), db, mealTime);
assert(!('photoStatus' in photoRows()[1]));
assert(!('photoStatus' in photoRows()[2]));
const exit = { ...photoRequest('CHECK_OUT', 3), withoutPhoto: true };
const checkout = await recordKioskPunch(exit, db, mealTime);
assert.equal(checkout.photoPendingReview, true);
assert.deepEqual(await recordKioskPunch(exit, db), checkout);
assert.equal(photoRows()[3].photoStatus, 'MISSING');
assert(!('photo' in photoRows()[3]));
await assert.rejects(updateKioskEmployee('org-b', photoEmployee.employee.id, { requiresPunchPhoto: false }, db), { code: 'NOT_FOUND' });
await updateKioskEmployee('org-a', photoEmployee.employee.id, { requiresPunchPhoto: false }, db);
assert.deepEqual((await identifyKioskEmployee(photoCredentials, db)).photoActions, []);
await recordKioskPunch({ ...photoRequest('CHECK_IN', 4), photo }, db);
assert(!('photoStatus' in photoRows()[4]));

let storedPhotoStatus = 'CAPTURED';
let hasPhoto = true;
const photoDb = {
  kioskPunchPhoto: {
    findFirst: async ({ where, select }) => {
      assert.deepEqual(select, { jpeg: true });
      assert(!('expiresAt' in where));
      return hasPhoto && where.punchId === 'entry-a' && where.punch.employee.clock.organizationId === 'org-a' ? { jpeg } : null;
    },
    deleteMany: async ({ where }) => {
      if (!hasPhoto || where.punchId !== 'entry-a' || where.punch.employee.clock.organizationId !== 'org-a') return { count: 0 };
      hasPhoto = false;
      return { count: 1 };
    },
  },
  kioskPunch: {
    update: async ({ where, data }) => {
      assert.deepEqual(where, { id: 'entry-a' });
      assert.deepEqual(data, { photoStatus: 'DELETED' });
      storedPhotoStatus = data.photoStatus;
    },
  },
  $transaction: async (operation) => operation(photoDb),
};
assert.deepEqual(await getKioskPunchPhoto('org-a', 'entry-a', photoDb), { jpeg });
assert.equal(await getKioskPunchPhoto('org-b', 'entry-a', photoDb), null);
assert.equal(await deleteKioskPunchPhoto('org-b', 'entry-a', photoDb), false);
assert.equal(storedPhotoStatus, 'CAPTURED');
const evidenceDayDb = {
  ...dailyDb,
  $queryRaw: async () => [],
  kioskEmployee: {
    async findMany({ select }) {
      assert.deepEqual(select.punches.select.photo, { select: { punchId: true } });
      return [{
        ...photoEmployee.employee,
        schedules: [],
        punches: [
          { id: 'entry-a', ...punchFields(photoRows()[0]), photoStatus: storedPhotoStatus, photo: hasPhoto ? { punchId: 'entry-a' } : null },
          { id: 'exit-a', ...punchFields(photoRows()[3]), photoStatus: 'MISSING', photo: null },
        ],
      }];
    },
  },
};
const later = new Date('2027-03-01T00:00:00.000Z');
const visibleEvidence = await getKioskDailyAttendance('org-a', '2026-11-24', evidenceDayDb, later);
const [visibleEntry, missingExit] = visibleEvidence.people[0].punches;
assert.equal(visibleEntry.photoPunchId, 'entry-a');
assert(!('photo' in visibleEntry));
assert.equal(missingExit.photoStatus, 'MISSING');
assert.equal(await deleteKioskPunchPhoto('org-a', 'entry-a', photoDb), true);
assert.equal(await getKioskPunchPhoto('org-a', 'entry-a', photoDb), null);
assert.equal(await deleteKioskPunchPhoto('org-a', 'entry-a', photoDb), false);
const deletedEvidence = await getKioskDailyAttendance('org-a', '2026-11-24', evidenceDayDb, later);
const deletedEntry = deletedEvidence.people[0].punches[0];
assert.equal(deletedEntry.photoStatus, 'DELETED');
assert.equal(deletedEntry.recordedAt, visibleEntry.recordedAt);
assert(!('photoPunchId' in deletedEntry));
console.log('Foto de checada: configuración por persona, JPEG, reintentos, revisión, conservación y eliminación por organización (base simulada).');

const locationEmployee = await createKioskEmployee('org-a', {
  ...person, code: 'LOC1', requiresPunchPhoto: true, requiresPunchLocation: true,
}, db, keySequence(998), nov24);
const locationCredentials = { publicKey, punchKey: locationEmployee.punchKey };
const locationRequest = (type, revision) => ({ ...locationCredentials, type, revision, requestId: randomUUID() });
const point = { latitude: 20.5888, longitude: -100.3899, accuracyMeters: 18.5 };
assert.equal(created.employee.requiresPunchLocation, false);
assert.deepEqual((await identifyKioskEmployee(locationCredentials, db)).locationActions, ['CHECK_IN']);
const locatedEntry = { ...locationRequest('CHECK_IN', 0), photo };
await assert.rejects(recordKioskPunch(locatedEntry, db, beforeMidnight), { code: 'LOCATION_REQUIRED' });
await assert.rejects(recordKioskPunch({ ...locatedEntry, location: { ...point, latitude: 100 } }, db, beforeMidnight), { code: 'VALIDATION_ERROR' });
const locationRows = () => records.filter((row) => row.employeeId === locationEmployee.employee.id);
assert.equal(locationRows().length, 0);
const withBoth = { ...locatedEntry, location: point };
const [firstLocation, repeatedLocation] = await Promise.all([
  recordKioskPunch(withBoth, db, beforeMidnight),
  recordKioskPunch(withBoth, db, beforeMidnight),
]);
assert.deepEqual(firstLocation, repeatedLocation);
assert(!('location' in firstLocation) && !('locationLatitude' in firstLocation));
assert.equal(locationRows().length, 1);
const captured = locationRows()[0];
assert.equal(captured.photoStatus, 'CAPTURED');
assert.equal(captured.locationStatus, 'CAPTURED');
assert.deepEqual([captured.locationLatitude, captured.locationLongitude, captured.locationAccuracyMeters], Object.values(point));
await recordKioskPunch({ ...locationRequest('MEAL_OUT', 1), location: point }, db, mealTime);
assert(!('locationStatus' in locationRows()[1]));
assert.deepEqual((await identifyKioskEmployee(locationCredentials, db)).locationActions, []);
await recordKioskPunch(locationRequest('MEAL_IN', 2), db, mealTime);
const fallback = { ...locationRequest('CHECK_OUT', 3), withoutLocation: true, withoutPhoto: true };
const reviewed = await recordKioskPunch(fallback, db, mealTime);
assert.equal(reviewed.locationPendingReview, true);
assert.equal(reviewed.photoPendingReview, true);
assert.deepEqual(await recordKioskPunch(fallback, db), reviewed);
assert(!('locationLatitude' in locationRows()[3]));
await assert.rejects(updateKioskEmployee('org-b', locationEmployee.employee.id, { requiresPunchLocation: false }, db), { code: 'NOT_FOUND' });
await updateKioskEmployee('org-a', locationEmployee.employee.id, { requiresPunchLocation: false }, db);
const toggled = await identifyKioskEmployee(locationCredentials, db);
assert.deepEqual(toggled.locationActions, []);
assert.deepEqual(toggled.photoActions, ['CHECK_IN']);
await recordKioskPunch({ ...locationRequest('CHECK_IN', 4), photo, location: point }, db);
assert(!('locationStatus' in locationRows()[4]));

const locationDb = {
  kioskPunch: {
    findFirst: async ({ where, select }) => {
      assert.deepEqual(select, { locationLatitude: true, locationLongitude: true, locationAccuracyMeters: true });
      return where.id === 'loc-entry' && where.locationStatus === 'CAPTURED' &&
        where.employee.clock.organizationId === 'org-a' ? captured : null;
    },
  },
};
assert.deepEqual(await getKioskPunchLocation('org-a', 'loc-entry', locationDb), point);
await assert.rejects(getKioskPunchLocation('org-b', 'loc-entry', locationDb), { code: 'NOT_FOUND' });
const mapUrl = new URL(await getKioskPunchMapUrl('org-a', 'loc-entry', locationDb));
assert.equal(mapUrl.origin, 'https://www.google.com');
assert.equal(mapUrl.pathname, '/maps/search/');
assert.deepEqual(Object.fromEntries(mapUrl.searchParams), { api: '1', query: '20.5888,-100.3899' });
await assert.rejects(getKioskPunchMapUrl('org-b', 'loc-entry', locationDb), { code: 'NOT_FOUND' });
const locatedDay = await getKioskDailyAttendance('org-a', '2026-11-24', {
  ...evidenceDayDb,
  kioskEmployee: {
    async findMany({ select }) {
      assert.equal(select.punches.select.locationStatus, true);
      assert.equal(select.punches.select.locationAccuracyMeters, true);
      assert(!('locationLatitude' in select.punches.select));
      return [{
        ...locationEmployee.employee, schedules: [],
        punches: [
          { id: 'loc-entry', ...punchFields(captured), locationStatus: 'CAPTURED', locationAccuracyMeters: point.accuracyMeters },
          { id: 'loc-exit', ...punchFields(locationRows()[3]), locationStatus: 'MISSING' },
        ],
      }];
    },
  },
}, morning);
assert.equal(locatedDay.people[0].punches[0].locationPunchId, 'loc-entry');
assert.equal(locatedDay.people[0].punches[0].locationAccuracyMeters, point.accuracyMeters);
assert(!('locationLatitude' in locatedDay.people[0].punches[0]));
assert.equal(locatedDay.people[0].punches[1].locationStatus, 'MISSING');
console.log('Ubicación de checada: foto combinada, precisión, reintentos, permiso omitido, comida y consulta por organización (base simulada).');

const rotationClock = () => new Date('2026-12-06T18:00:00Z');
const standard = { weekdays: [1, 2, 3, 4, 5, 6, 7], toleranceMinutes: 5 };
const night = await saveKioskShift('org-a', 'Tercero', { ...standard, start: '22:00', end: '06:00' }, null, db);
const evening = await saveKioskShift('org-a', 'Segundo', { ...standard, weekdays: [1, 2, 3, 4, 5, 6], start: '14:00', end: '22:00' }, null, db);
const early = await saveKioskShift('org-a', 'Primero', { ...standard, start: '05:00', end: '13:00' }, null, db);
assert.equal((await listKioskShifts('org-b', db)).length, 0);
await assert.rejects(saveKioskShift('org-b', 'Ajeno', { ...standard, start: '06:00', end: '14:00' }, night.id, db), { code: 'NOT_FOUND' });
const rotation = (await createKioskEmployee('org-a', {
  code: 'ROT-1', fullName: 'Persona rotativa',
  shiftPlan: { shiftId: night.id, changes: [] },
}, db, () => 857912, rotationClock)).employee;
await assert.rejects(updateKioskEmployeeShiftPlan('org-b', rotation.id, { shiftId: evening.id, changes: [] }, db, rotationClock),
  { code: 'NOT_FOUND' });
await assert.rejects(updateKioskEmployeeShiftPlan('org-a', rotation.id, { shiftId: early.id, changes: [] }, db, rotationClock),
  /se empalman el 2026-12-07/);
const plans = { shiftId: evening.id, changes: [
  { date: '2026-12-08', shiftId: null }, { date: '2026-12-09', shiftId: early.id },
] };
await updateKioskEmployeeShiftPlan('org-a', rotation.id, plans, db, rotationClock);
const rotating = (await getKioskClock('org-a', db, rotationClock())).employees.find(item => item.id === rotation.id);
assert.equal(rotating.workSchedule.shiftName, 'Tercero');
assert.equal(rotating.upcomingWorkSchedule.shiftName, 'Segundo');
assert.deepEqual(rotating.upcomingWorkSchedules.map(item => item.effectiveOn), ['2026-12-07', '2026-12-08', '2026-12-09']);
const changed = { ...standard, start: '15:00', end: '23:00' };
await saveKioskShift('org-a', 'Segundo actualizado', changed, evening.id, db);
await updateKioskEmployeeShiftPlan('org-a', rotation.id, plans, db, rotationClock);
const employeeSchedules = schedules.filter(item => item.employeeId === rotation.id).sort((a, b) => b.effectiveOn - a.effectiveOn);
assert.equal(employeeSchedules.find(item => item.shiftId === evening.id).startMinute, 840);
const atMinute = kioskMinuteLookup('America/Mexico_City');
const punchAt = (date, minute, type, ordinal) => ({ type, ordinal, recordedAt: atMinute(date, minute) });
const rotationPunches = [
  punchAt('2026-12-06', 1320, 'CHECK_IN', 1),
  punchAt('2026-12-07', 360, 'CHECK_OUT', 2),
  punchAt('2026-12-07', 840, 'CHECK_IN', 3),
  punchAt('2026-12-07', 1320, 'CHECK_OUT', 4),
];
const attendance = (date, nextDay, punches) => kioskAttendanceForDay({
  ...employees.find(item => item.id === rotation.id), schedules: employeeSchedules, punches,
}, { date, nextStart: atMinute(nextDay, 0), atMinute, now: new Date('2026-12-10T18:00:00Z') });
assert.deepEqual(attendance('2026-12-06', '2026-12-07', rotationPunches.slice(0, 2)).punches.map(item => item.ordinal), [1, 2]);
assert.deepEqual(attendance('2026-12-07', '2026-12-08', rotationPunches.slice(1)).punches.map(item => item.ordinal), [3, 4]);
assert.equal(attendance('2026-12-08', '2026-12-09', []).kind, 'REST');
assert.equal(attendance('2026-12-09', '2026-12-10', []).startAt.toISOString(), atMinute('2026-12-09', 300).toISOString());
console.log('Turnos programados: separación por organización, vigencias, descanso, empalmes y cruce de medianoche OK (base simulada).');

await updateKioskEmployee('org-a', rotation.id, { code: 'ROT-2', fullName: '  aLEJANDRA  DE la cRUZ-lÓPEZ ' }, db);
const renamed = employees.find(item => item.id === rotation.id);
assert.equal(renamed.fullName, 'Alejandra de la Cruz-López');
assert.equal(renamed.code, 'ROT-2');
await assert.rejects(updateKioskEmployee('org-b', rotation.id, { code: 'XX', fullName: 'Ajeno' }, db), { code: 'NOT_FOUND' });
await assert.rejects(updateKioskEmployee('org-a', rotation.id, { code: created.employee.code, fullName: 'Duplicado' }, db),
  { code: 'CONFLICT' });
await updateKioskEmployeeShiftPlan('org-a', rotation.id, { ...plans, restDates: ['2026-12-07'] }, db, rotationClock);
const rest = attendance('2026-12-07', '2026-12-08', rotationPunches.slice(1));
assert.equal(rest.kind, 'REST');
assert.deepEqual(rest.flags, ['REST_WORKED']);
assert.deepEqual(rest.punches.map(item => item.ordinal), [3, 4]);
assert.deepEqual(attendance('2026-12-06', '2026-12-07', rotationPunches.slice(0, 2)).punches.map(item => item.ordinal), [1, 2]);
assert.equal(attendance('2026-12-09', '2026-12-10', []).startAt.toISOString(), atMinute('2026-12-09', 300).toISOString());
assert.deepEqual((await getKioskClock('org-a', db, rotationClock())).employees.find(item => item.id === rotation.id).restDates, ['2026-12-07']);
await assert.rejects(updateKioskEmployeeShiftPlan('org-a', rotation.id, { ...plans, restDates: ['2026-12-06'] }, db, rotationClock),
  { code: 'VALIDATION_ERROR' });
const afterRest = () => new Date('2026-12-07T18:00:00Z');
await updateKioskEmployeeShiftPlan('org-a', rotation.id, { shiftId: null, changes: [{ date: '2026-12-09', shiftId: early.id }], restDates: [] }, db, afterRest);
assert.equal(renamed.restDates[0].toISOString().slice(0, 10), '2026-12-07');
const earlyCustom = { ...standard, start: '05:00', end: '13:00' };
renamed.restDates = [];
await assert.rejects(updateKioskEmployeeSchedule('org-a', rotation.id, earlyCustom, db, rotationClock), /se empalman el 2026-12-07/);
renamed.restDates = [new Date('2026-12-07')];
const custom = await updateKioskEmployeeSchedule('org-a', rotation.id, earlyCustom, db, rotationClock);
assert.equal(custom.workSchedule.effectiveOn, '2026-12-07');
assert.equal(custom.workSchedule.shiftId, undefined);
assert.equal(renamed.restDates[0].toISOString().slice(0, 10), '2026-12-07');
console.log('Descanso de un día, checadas de madrugada, edición de identidad y conservación histórica OK (base simulada).');
