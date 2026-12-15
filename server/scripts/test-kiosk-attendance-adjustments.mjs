import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { getKioskDailyAttendance, identifyKioskEmployee, recordKioskPunch, updateKioskIncidentReasons } from '../src/services/kioskClock.service.js';
import { saveKioskAttendanceAdjustment } from '../src/services/kioskAttendanceAdjustment.service.js';
import { prepareKioskPeriodReport, prepareKioskWeekReport } from '../src/services/kioskClockReport.service.js';
import { changeKioskAttendancePeriod, reviewKioskAttendancePeriod } from '../src/services/kioskAttendancePeriod.service.js';
import { kioskComparePunches } from '../src/utils/kioskAttendance.util.js';
import { buildWeeklyPunctualityReportDocument } from '../src/utils/workforcePunctualityReport.util.js';

process.env.SESSION_SECRET = 'fixture';
const publicKey = 'X'.repeat(32);
const punchKey = '000123';
const employeeId = 'person';
const admin = { id: 'admin', fullName: 'Administradora Prueba', organizationId: 'org' };
const kioskClock = { id: 'clock', organizationId: 'org', publicKey, timeZone: 'America/Mexico_City', organization: { name: 'Empresa' } };
kioskClock.incidentReasons = ['Permiso autorizado', 'Incapacidad'];
const employee = {
  id: employeeId, clockId: kioskClock.id, fullName: 'Colaborador de prueba', code: '001',
  isActive: true, createdAt: new Date('2026-11-01T12:00:00Z'),
  punchKeyDigest: createHmac('sha256', 'fixture').update(`kiosk-punch-key:v1:${publicKey}:${punchKey}`).digest('hex'),
  clock: kioskClock,
  schedules: [{ effectiveOn: new Date('2026-11-01'), weekdayMask: 31, startMinute: 480, endMinute: 1020, toleranceMinutes: 10 }],
};

const records = [{
  employeeId, ordinal: 1, type: 'CHECK_IN', recordedAt: new Date('2026-11-24T14:00:00Z'), requestId: randomUUID(),
}];
const history = [];
const periods = [];
const byTime = (items) => [...items].sort(kioskComparePunches);
const compare = (value, bounds = {}) =>
  (bounds.gte == null || value >= bounds.gte) && (bounds.gt == null || value > bounds.gt) &&
  (bounds.lt == null || value < bounds.lt) && (bounds.lte == null || value <= bounds.lte);
const project = (row, select) => row && Object.fromEntries(Object.keys(select).map(key => [key, row[key]]));
const exactPeriod = (where) => {
  const { clockId, from, to } = where.clockId_from_to;
  return periods.find(row => row.clockId === clockId && +row.from === +from && +row.to === +to);
};
let transaction = Promise.resolve();
const db = {
  kioskAttendancePeriod: {
    findUnique: async ({ where }) => exactPeriod(where),
    findMany: async ({ where }) => periods.filter(row => row.clockId === where.clockId && row.closedAt &&
      compare(row.from, where.from) && compare(row.to, where.to)),
    findFirst: async ({ where }) => periods.find(row => row.clockId === where.clockId && row.closedAt &&
      (where.from instanceof Date ? +row.from === +where.from : compare(row.from, where.from)) &&
      (where.to instanceof Date ? +row.to === +where.to : compare(row.to, where.to))),
    async upsert({ where, create, update }) {
      const existing = exactPeriod(where);
      if (existing) return Object.assign(existing, update);
      const row = { id: String(periods.length + 1), ...create };
      periods.push(row);
      return row;
    },
    async update({ where, data }) { return Object.assign(exactPeriod(where), data); },
  },
  kioskClock: {
    findUnique: async ({ where }) => where.organizationId === 'org' ? kioskClock : null,
    async updateMany({ where, data }) {
      if (where.organizationId !== kioskClock.organizationId ||
          JSON.stringify(where.incidentReasons.equals) !== JSON.stringify(kioskClock.incidentReasons)) return { count: 0 };
      Object.assign(kioskClock, data);
      return { count: 1 };
    },
  },
  kioskEmployee: {
    count: async ({ where }) => where.clockId === kioskClock.id && where.id.in.includes(employee.id) ? 1 : 0,
    findFirst: async ({ where }) => employee.punchKeyDigest === where.punchKeyDigest && where.clock.publicKey === publicKey ? employee : null,
    findMany: async ({ where, select }) => {
      if (where.id && (typeof where.id === 'string' ? where.id !== employee.id : !where.id.in.includes(employee.id))) return [];
      return [{
        ...project(employee, select),
        punches: byTime(records.filter(row => compare(row.recordedAt, select.punches.where.recordedAt)))
          .map(row => project(row, select.punches.select)),
        attendanceAdjustments: history.filter(item => {
          const filters = select.attendanceAdjustments.where;
          const same = filters.date instanceof Date ? +item.date === +filters.date : compare(item.date, filters.date);
          return same && compare(item.createdAt, filters.createdAt) && (!filters.action || filters.action.in.includes(item.action));
        }).map(row => project(row, select.attendanceAdjustments.select)),
      }];
    },
  },
  kioskPunchPhoto: {
    findMany: async ({ where }) => records.filter(row => row.photo?.jpeg &&
      where.OR.some(filter => filter.punchId === row.id && filter.punch.employeeId === employee.id))
      .map(row => ({ punchId: row.id, jpeg: row.photo.jpeg })),
  },
  kioskPunch: {
    findFirst: async ({ where, select, orderBy }) => {
      const matching = records.filter(row => compare(row.recordedAt, where.recordedAt));
      const ordered = Array.isArray(orderBy) ? byTime(matching) : [...matching].sort((a, b) => a.ordinal - b.ordinal);
      return project(orderBy[0]?.recordedAt === 'asc' ? ordered[0] : ordered.at(-1), select);
    },
    findMany: async ({ where, select }) => records.filter(row => compare(row.recordedAt, where.recordedAt)).map(row => project(row, select)),
    findUnique: async ({ where, select }) => project(records.find(row => row.requestId === where.employeeId_requestId.requestId), select),
    create: async ({ data, select }) => {
      records.push(data);
      return project(data, select);
    },
    createMany: async ({ data }) => records.push(...data),
    update: async ({ where, data }) => Object.assign(records.find(row => row.ordinal === where.employeeId_ordinal.ordinal), data),
  },
  kioskAttendanceAdjustment: {
    findUnique: async ({ where, select }) => project(history.find(item => item.requestId === where.employeeId_requestId.requestId), select),
    create: async ({ data, select }) => {
      const entry = { id: String(history.length + 1), ...data };
      history.push(entry);
      return project(entry, select);
    },
  },
  async $queryRaw(strings, first, second) {
    const sql = strings.join('');
    if (sql.includes('octet_length')) {
      const selection = new Map(JSON.parse(first).map(({ punchId, employeeId }) => [punchId, employeeId]));
      const photos = second === 'org' ? records.filter(row => row.photo?.jpeg && selection.get(row.id) === employee.id) : [];
      return [{ count: photos.length, bytes: photos.reduce((sum, row) => sum + row.photo.jpeg.length, 0), ids: photos.map(row => row.id) }];
    }
    if (sql.includes('FOR UPDATE OF employee')) {
      return first === employeeId && second === 'org'
        ? [{ createdAt: employee.createdAt, clockId: kioskClock.id, timeZone: kioskClock.timeZone, incidentReasons: kioskClock.incidentReasons }]
        : [];
    }
    if (sql.includes('FROM "KioskClock" WHERE')) return first === 'org' ? [kioskClock] : [];
    if (sql.includes('FOR UPDATE')) return [employee];
    const previous = byTime(records.filter(row => row.recordedAt < first)).at(-1);
    return previous && previous.type !== 'CHECK_OUT' ? [{ id: employeeId, type: previous.type }] : [];
  },
  $transaction(work) {
    const next = transaction.then(async () => {
      const snapshot = structuredClone(records);
      const previousSize = history.length;
      try { return await work(db); }
      catch (error) {
        records.splice(0, records.length, ...snapshot);
        history.length = previousSize;
        throw error;
      }
    });
    transaction = next.catch(() => {});
    return next;
  },
};

const now = () => new Date('2026-11-25T22:00:00Z');
const credentials = { publicKey, punchKey };
const time = (type, value) => ({ type, time: value, nextDay: false });
const input = (date, action, params) => ({
  requestId: randomUUID(), date, action, reason: 'Permiso autorizado', note: 'Motivo de prueba privado', ...params,
});
const save = (data) => saveKioskAttendanceAdjustment(admin, employeeId, data, db, now);
const today = () => getKioskDailyAttendance('org', '2026-11-25', db, now()).then(({ people }) => people[0]);

assert.deepEqual((await identifyKioskEmployee(credentials, db)).actions, ['MEAL_OUT', 'CHECK_OUT']);
const missingExit = input('2026-11-24', 'ADD_PUNCH', { events: [time('CHECK_OUT', '17:00')] });
await assert.rejects(saveKioskAttendanceAdjustment({ ...admin, organizationId: 'otra' }, employeeId, missingExit, db, now), { code: 'NOT_FOUND' });
await assert.rejects(save({ ...missingExit, reason: 'Etiqueta ajena' }), { code: 'CONFLICT' });
const [saveOne, retry] = await Promise.all([save(missingExit), save(missingExit)]);
assert.deepEqual(saveOne, retry);
assert.equal(records.length, 2);
assert.equal(history.length, 1);
assert.equal(history[0].isCatalogReason, true);
assert.equal(records[1].isManual, true);
assert.deepEqual((await identifyKioskEmployee(credentials, db)).actions, ['CHECK_IN']);
const swipe = { ...credentials, revision: 2, type: 'CHECK_IN', requestId: randomUUID() };
const original = await recordKioskPunch(swipe, db, () => new Date('2026-11-25T14:15:00Z'));
const justification = input('2026-11-25', 'JUSTIFY', { incident: 'LATE', reason: 'Incapacidad' });
await assert.rejects(save({ ...justification, reason: 'Categoría ajena' }), { code: 'CONFLICT' });
const savedJustification = await save(justification);
assert.deepEqual(await save(justification), savedJustification);
await assert.rejects(save({ ...justification, requestId: randomUUID() }), { code: 'CONFLICT' });
assert.deepEqual((await today()).attendance.flags, ['LATE']);
assert.match((await prepareKioskWeekReport('org', '2026-11-23', db, now())).html, /Retardo justificado/);

const historicalPair = input('2026-11-23', 'ADD_PUNCH', { events: [time('CHECK_IN', '08:00'), time('CHECK_OUT', '17:00')] });
await save(historicalPair);
const kioskState = await identifyKioskEmployee(credentials, db);
assert.equal(kioskState.revision, 5);
assert.deepEqual(kioskState.actions, ['MEAL_OUT', 'CHECK_OUT']);
await assert.rejects(recordKioskPunch({ ...credentials, revision: 3, type: 'CHECK_OUT', requestId: randomUUID() }, db, now), { code: 'INVALID_STATE' });

const correction = input('2026-11-25', 'EDIT_PUNCH', {
  ordinal: original.ordinal, previousAt: original.recordedAt.toISOString(), time: '08:05', nextDay: false,
});
await assert.rejects(save({ ...correction, reason: 'Etiqueta ajena' }), { code: 'CONFLICT' });
await save(correction);
const corrected = await today();
assert.deepEqual(corrected.attendance.flags, ['ON_TIME']);
assert.equal(corrected.attendance.punches[0].recordedAt.toISOString(), '2026-11-25T14:05:00.000Z');
assert.equal(corrected.attendance.punches[0].originalRecordedAt.toISOString(), correction.previousAt);
assert.equal(corrected.adjustments.at(-1).actorName, admin.fullName);
assert.deepEqual(corrected.attendance.punches[0].history.map(({ action, previousAt, recordedAt, actorName, reason, note }) =>
  ({ action, previousAt, recordedAt, actorName, reason, note })), [{
  action: 'EDIT_PUNCH', previousAt: correction.previousAt, recordedAt: '2026-11-25T14:05:00.000Z',
  actorName: admin.fullName, reason: correction.reason, note: correction.note,
}]);
assert.equal(corrected.adjustments.find(({ action }) => action === 'JUSTIFY').note, justification.note);
assert.deepEqual(await recordKioskPunch(swipe, db, now), original);
await assert.rejects(save({ ...correction, requestId: randomUUID() }), { code: 'CONFLICT' });
await assert.rejects(save(input('2026-11-25', 'ADD_PUNCH', { events: [time('CHECK_IN', '09:00')] })), { code: 'CONFLICT' });
await assert.rejects(save(input('2026-11-25', 'ADD_PUNCH', { events: [time('CHECK_OUT', '17:00')] })), { code: 'VALIDATION_ERROR' });
const manualExit = records.find(row => row.isManual && row.type === 'CHECK_OUT');
await save(input('2026-11-24', 'EDIT_PUNCH', {
  ordinal: manualExit.ordinal, previousAt: manualExit.recordedAt.toISOString(), time: '16:55', nextDay: false,
}));
const manualDay = (await getKioskDailyAttendance('org', '2026-11-24', db, now())).people[0];
assert.deepEqual(manualDay.attendance.punches.find(({ ordinal }) => ordinal === manualExit.ordinal)
  .history.map(({ action }) => action).sort(), ['ADD_PUNCH', 'EDIT_PUNCH']);
assert.equal(manualDay.adjustments.length, 2);
assert.equal(manualDay.attendance.earlyExitMinutes, 5);
const period = { mode: 'range', from: '2026-11-24', to: '2026-11-25', format: 'csv' };
const pending = await prepareKioskPeriodReport('org', period, db, now());
assert.match(pending.buffer.toString(), /"Incidencias pendientes","Incidencias justificadas"/);
assert.match(pending.buffer.toString(), /"Salida anticipada \(5 min\)",""/);
assert.match(pending.buffer.toString(), /"Entrada - checada original","Entrada - hora ajustada","Entrada - hora agregada manualmente","Entrada - motivo del ajuste"/);
assert.match(pending.buffer.toString(), /"2026-11-25 08:15","2026-11-25 08:05","","Permiso autorizado"/);
assert.match(pending.buffer.toString(), /"Sin checada original","2026-11-24 16:55","2026-11-24 17:00","Permiso autorizado"/);

const previous = kioskClock.incidentReasons;
await assert.rejects(updateKioskIncidentReasons('org', previous, ['Permiso', ' permiso '], db), { code: 'VALIDATION_ERROR' });
await assert.rejects(updateKioskIncidentReasons('other-org', previous, ['Permiso'], db), { code: 'CONFLICT' });
const catalog = await updateKioskIncidentReasons('org', previous, [' Permiso   autorizado '], db);
assert.deepEqual(catalog.incidentReasons, ['Permiso autorizado']);
await assert.rejects(updateKioskIncidentReasons('org', previous, ['Sobrescribir'], db), { code: 'CONFLICT' });
await assert.rejects(save(input('2026-11-24', 'JUSTIFY', { incident: 'EARLY_EXIT', reason: 'Incapacidad' })), { code: 'CONFLICT' });
await save(input('2026-11-24', 'JUSTIFY', { incident: 'EARLY_EXIT', reason: 'Permiso autorizado', note: '  ' }));
assert.equal(history.at(-1).note, null);
await updateKioskIncidentReasons('org', catalog.incidentReasons, ['Permiso personal'], db);
const justified = await prepareKioskPeriodReport('org', period, db, now());
assert.match(justified.buffer.toString(), /"","Salida anticipada justificada \(5 min\) · Permiso autorizado"/);
assert.match(justified.buffer.toString(), /Retardo justificado · Incapacidad \(historial\)/);
assert.doesNotMatch(justified.buffer.toString(), /Motivo de prueba privado|Permiso personal/);
const report = await prepareKioskWeekReport('org', '2026-11-23', db, now());
assert.match(report.html, /Sin checada original<\/div><div>Agregada manualmente 08:00<\/div><div>Motivo del ajuste: Permiso autorizado/);
assert.match(report.html, /Registrada 08:15<\/div><div>Ajustada 08:05<\/div><div>Motivo del ajuste: Permiso autorizado/);
assert.match(report.html, /Sin checada original<\/div><div>Agregada manualmente 17:00<\/div><div>Ajustada 16:55<\/div><div>Motivo del ajuste: Permiso autorizado/);
assert.match(report.html, /<strong>SAJ \(5 min\)<\/strong><span>Permiso autorizado<\/span>/);
assert.match(report.html, /<dt>SAJ<\/dt><dd>Salida anticipada justificada<\/dd>/);
assert.doesNotMatch(report.html, /<dt>RJ<\/dt>/);
assert.doesNotMatch(report.html, /Motivo de prueba privado/);

const sharedReason = 'Permiso autorizado · Operación <A>';
const savedLabels = [`Retardo justificado · ${sharedReason}`, `Salida anticipada justificada (47 min) · ${sharedReason}`];
const pendingLabel = 'Checada incompleta';
const testStatus = (labels) => buildWeeklyPunctualityReportDocument({
  ...report, useAttendancePunchLabels: true,
  people: [{ ...report.people[0], days: [{
    justifiedIncidents: labels, pendingIncidents: [pendingLabel], status: 'LATE',
    cells: { day: 'Jue 26 nov', status: [...labels, pendingLabel].join(' · ') },
  }] }],
});
const grouped = testStatus(savedLabels);
assert.match(grouped, /<strong>RJ · SAJ \(47 min\)<\/strong><span>Permiso autorizado · Operación &lt;A&gt;<\/span>/);
assert.equal(grouped.split('Permiso autorizado').length, 2);
assert.match(grouped, /<span class="kiosk-status-pending">Checada incompleta<\/span>/);
assert.match(grouped, /<dt>RJ<\/dt><dd>Retardo justificado<\/dd>/);
assert.doesNotMatch(grouped, /<dt>CIJ<\/dt>/);
const distinct = testStatus([savedLabels[0], 'Salida anticipada justificada (47 min) · Falla del sistema']);
assert.match(distinct, /<strong>RJ<\/strong><span>Permiso autorizado · Operación &lt;A&gt;<\/span>.*<strong>SAJ \(47 min\)<\/strong><span>Falla del sistema<\/span>/);
assert.doesNotMatch(testStatus([]), /id="kiosk-status-legend-title"/);

await save(input('2026-11-24', 'EDIT_PUNCH', {
  ordinal: manualExit.ordinal, previousAt: manualExit.recordedAt.toISOString(), time: '17:30', nextDay: false,
  reason: 'Permiso personal',
}));
const lateExitDay = (await getKioskDailyAttendance('org', '2026-11-24', db, now())).people[0];
assert.ok(lateExitDay.attendance.flags.includes('LATE_EXIT'));
assert.equal(lateExitDay.overtime, null);
assert.equal((await today()).overtime, null);
const overtimePunches = structuredClone(records);
const overtime = input('2026-11-25', 'SET_OVERTIME', { reason: 'Permiso personal', overtimeMinutes: 45, overtimeRevision: 0 });
await assert.rejects(save({ ...overtime, overtimeMinutes: 1441 }), { code: 'VALIDATION_ERROR' });
await assert.rejects(save({ ...overtime, date: '2026-11-26' }), { code: 'VALIDATION_ERROR' });
await assert.rejects(save({ ...overtime, reason: 'Etiqueta ajena' }), { code: 'CONFLICT' });
await assert.rejects(saveKioskAttendanceAdjustment({ ...admin, organizationId: 'otra' }, employeeId, overtime, db, now), { code: 'NOT_FOUND' });
const [overtimeCreated, overtimeRetry] = await Promise.all([save(overtime), save(overtime)]);
assert.deepEqual(overtimeCreated, overtimeRetry);
await assert.rejects(save({ ...overtime, requestId: randomUUID() }), { code: 'CONFLICT' });
assert.equal((await today()).overtime.overtimeMinutes, 45);
assert.equal((await today()).overtime.actorName, admin.fullName);
assert.match((await prepareKioskPeriodReport('org', period, db, now())).buffer.toString(),
  /"Minutos de tiempo extra","Etiqueta de tiempo extra"[\s\S]*"45","Permiso personal"/);
const overtimePdf = await prepareKioskWeekReport('org', '2026-11-23', db, now());
assert.match(overtimePdf.html, />Tiempo extra<.*overtime-column"><div>45 min<\/div><div>Permiso personal<\/div>/s);
assert.equal(overtimePdf.people[0].days.find(day => day.dateKey === overtime.date).workedMinutes,
  report.people[0].days.find(day => day.dateKey === overtime.date).workedMinutes);
await save({ ...overtime, requestId: randomUUID(), overtimeMinutes: 75, overtimeRevision: 1 });
assert.equal((await today()).overtime.overtimeMinutes, 75);
assert.deepEqual(history.filter(item => item.action === 'SET_OVERTIME').map(item => item.overtimeMinutes), [45, 75]);
await save({ ...overtime, requestId: randomUUID(), overtimeMinutes: 0, overtimeRevision: 2 });
assert.equal((await today()).overtime.overtimeMinutes, 0);
assert.doesNotMatch((await prepareKioskPeriodReport('org', period, db, now())).buffer.toString(), /"75","Permiso personal"/);
assert.deepEqual(records, overtimePunches);

const closeRange = { from: '2026-11-24', to: '2026-11-24' };
const closeInput = { ...closeRange, action: 'close', acceptIncidents: true };
const changePeriod = (data) => changeKioskAttendancePeriod(admin, data, db, now);
const closePreview = await reviewKioskAttendancePeriod('org', closeRange, db, now());
assert.ok(closePreview.ended);
assert.equal(closePreview.open, false);
assert.match(closePreview.issues[0].labels.join(' '), /Salida posterior/);
await assert.rejects(changePeriod({ ...closeInput, acceptIncidents: false }), { code: 'CONFLICT' });
await assert.rejects(changePeriod({ ...closeInput, to: '2026-11-25' }), { code: 'CONFLICT' });
await assert.rejects(changeKioskAttendancePeriod({ ...admin, organizationId: 'otra' }, closeInput, db, now), { code: 'NOT_FOUND' });
await assert.rejects(changeKioskAttendancePeriod(admin, { ...closeInput, from: '2026-11-25', to: '2026-11-25' },
  db, () => new Date('2026-11-26T22:00:00Z')), /jornadas abiertas/);
const photoPunch = records.find(row => row.ordinal === 1);
photoPunch.id = 'photo-original';
photoPunch.photoStatus = 'CAPTURED';
photoPunch.photo = { jpeg: Buffer.from([1, 2, 3]) };
const attempts = await Promise.allSettled([changePeriod(closeInput), changePeriod(closeInput)]);
assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
const closed = attempts.find(result => result.status === 'fulfilled').value;
assert.equal(closed.history[0].actorName, admin.fullName);
await assert.rejects(changePeriod({ ...closeInput, from: '2026-11-23' }), /ya está cerrado/);
assert.equal((await reviewKioskAttendancePeriod('org', { ...closeRange, from: '2026-11-23' }, db, now())).overlap.from, closeRange.from);
const closedReview = await reviewKioskAttendancePeriod('org', closeRange, db, now());
assert.deepEqual(closedReview.issues, []);
assert.equal(closedReview.settledCount, closePreview.issues.flatMap(issue => issue.labels).length);
const mixedReview = await reviewKioskAttendancePeriod('org', { ...closeRange, to: '2026-11-25' }, db, now());
assert.equal(mixedReview.settledCount, closedReview.settledCount);
assert.ok(mixedReview.issues.some(issue => issue.date === '2026-11-25'));
assert.ok(mixedReview.issues.every(issue => issue.date !== closeRange.from));
const longReview = { ...closeRange, from: '2026-09-01' };
assert.equal((await reviewKioskAttendancePeriod('org', longReview, db, now())).overlap.from, closeRange.from);
await assert.rejects(changePeriod({ ...longReview, action: 'close', acceptIncidents: true }), /ya está cerrado/);
const frozenPeriod = { ...closeRange, mode: 'range', format: 'csv' };
const frozen = await prepareKioskPeriodReport('org', frozenPeriod, db, now());
assert.match(frozen.buffer.toString(), /"Sin checada original","2026-11-24 17:30","2026-11-24 17:00","Permiso personal"/);
const previousName = employee.fullName;
const previousCode = employee.code;
employee.fullName = 'Nuevo nombre visible';
employee.code = '002';
assert.deepEqual((await prepareKioskPeriodReport('org', frozenPeriod, db, now())).buffer, frozen.buffer);
const frozenPdf = await prepareKioskPeriodReport('org', { ...frozenPeriod, format: 'pdf', includePhotos: true }, db, now());
assert.match(frozenPdf.html, /Corte cerrado\./);
assert.doesNotMatch(frozenPdf.html, /Nuevo nombre visible/);
assert.match(frozenPdf.html, /data:image\/jpeg;base64,AQID/);
const savedPerson = periods[0].snapshot.people[0];
const filteredFrozen = await prepareKioskPeriodReport('org', { ...frozenPeriod, employeeIds: [employeeId] }, db, now());
assert.deepEqual(filteredFrozen.buffer, frozen.buffer);
assert.ok(savedPerson.days.some(day => day.photoRefs.some(ref => ref.punchId === 'photo-original')));
for (const day of savedPerson.days) delete day.photoRefs;
const legacyIdentified = await prepareKioskPeriodReport('org', { ...frozenPeriod, format: 'pdf', includePhotos: true }, db, now());
assert.match(legacyIdentified.html, /data:image\/jpeg;base64,AQID/);
delete savedPerson.employeeId;
employee.id = 'persona-distinta';
employee.code = previousCode;
const legacyPdf = await prepareKioskPeriodReport('org', { ...frozenPeriod, format: 'pdf', includePhotos: true }, db, now());
assert.match(legacyPdf.html, /Se omitieron fotos de registros antiguos/);
assert.doesNotMatch(legacyPdf.html, /data:image\/jpeg;base64,/);
assert.deepEqual((await prepareKioskPeriodReport('org', frozenPeriod, db, now())).buffer, frozen.buffer);
assert.doesNotMatch((await prepareKioskPeriodReport('org', {
  ...frozenPeriod, employeeIds: ['persona-distinta'],
}, db, now())).buffer.toString(), /Nuevo nombre visible|2026-11-24/);
employee.id = employeeId;
savedPerson.employeeId = employeeId;
employee.code = previousCode;
const closedAdjustment = input(closeRange.from, 'SET_OVERTIME', {
  reason: 'Permiso personal', overtimeMinutes: 30, overtimeRevision: 0,
});
await assert.rejects(save(closedAdjustment), /Reabre el periodo/);
await assert.rejects(changePeriod({ ...closeRange, action: 'reopen', closedAt: '2026-01-01T00:00:00.000Z', reason: 'Corrección' }), /Actualiza/);
const reopened = await changePeriod({ ...closeRange, action: 'reopen', closedAt: closed.closedAt.toISOString(), reason: 'Corrección' });
assert.equal(reopened.closedAt, null);
assert.equal(reopened.history[0].reason, 'Corrección');
const reopenedReview = await reviewKioskAttendancePeriod('org', closeRange, db, now());
assert.equal(reopenedReview.settledCount, 0);
assert.deepEqual(reopenedReview.issues, closePreview.issues.map(issue => ({ ...issue, name: employee.fullName })));
await save(closedAdjustment);
assert.match((await prepareKioskPeriodReport('org', frozenPeriod, db, now())).buffer.toString(), /Nuevo nombre visible/);
employee.fullName = previousName;
employee.restDates = [new Date('2026-11-25')];
assert.ok((await today()).attendance.flags.includes('REST_WORKED'));
const restReview = await reviewKioskAttendancePeriod('org', { from: '2026-11-25', to: '2026-11-25' }, db, now());
assert.ok(restReview.issues.some(issue => issue.labels.includes('Checada en descanso programado')));
await save(input('2026-11-25', 'JUSTIFY', { incident: 'REST_WORKED', reason: 'Permiso personal' }));
const restCsv = await prepareKioskPeriodReport('org', period, db, now());
assert.match(restCsv.buffer.toString(), /Checada en descanso justificada/);
console.log('Incidencias: autorización, reintentos, salida omitida, secuencia cronológica, hora original, justificación y PDF OK (base simulada).');
console.log('Tiempo extra: alta, corrección, retiro, reintentos, aislamiento, CSV y PDF OK (base simulada).');
console.log('Periodos: revisión, cierre, solapamiento, exportación fija, bloqueo y reapertura OK (base simulada).');
