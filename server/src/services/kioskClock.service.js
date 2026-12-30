import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { prisma } from '../db/client.js';
import { resolveOrganizationIanaTimezone } from './organizationTimezone.service.js';
import { kioskPunchPhotoData, requiresKioskPunchPhoto } from './kioskPunchPhoto.service.js';
import { addDaysToDateKey, localDateKey, utcRangeForLocalDateInclusive } from './remoteWorkSessionHistory.service.js';
import { KIOSK_EXPORT_LIMITS } from '../utils/kioskExportLimits.js';
import {
  KIOSK_INCIDENT_REASONS_LIMIT, KIOSK_INCIDENT_REASON_MAX_LENGTH, KIOSK_NEXT_PUNCH,
  kioskAdjustmentFields, kioskAttendanceForDay, kioskAttendancePunchFields,
  kioskLatestPunchOrder, kioskMinuteLookup, kioskPunchOrder,
} from '../utils/kioskAttendance.util.js';
import {
  decodeWeekdayMask, encodeWeekdayMask, parseHmToMinute, parseWorkScheduleWeekdays,
  WORK_SCHEDULE_MAX_DURATION_MINUTES, WORK_SCHEDULE_TOLERANCE_MESSAGE,
} from '../utils/workforceWorkSchedule.util.js';

const punchFields = { type: true, recordedAt: true, ordinal: true };
const employeeFields = { id: true, code: true, fullName: true, isActive: true, requiresPunchPhoto: true, requiresPunchLocation: true };
const employeeInspectionFields = { curp: true, jobCategory: true };
export const kioskEmployerIdentityFields = { employerLegalName: true, employerRfc: true, employerRegistration: true };
const nameParticles = new Set(['de', 'del', 'la', 'las', 'los', 'y']);

function normalizeKioskEmployeeName(value) {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es-MX').split(' ').map((part, index) =>
    index && nameParticles.has(part) ? part : part.replace(/(^|[-'’])(\p{L})/gu, (_, join, letter) =>
      join + letter.toLocaleUpperCase('es-MX'))).join(' ');
}
const publicOrganization = { blocked: false, empresaPortalEnabled: true };

function kioskError(code, message) {
  return Object.assign(new Error(message), { code });
}

function invalidCredentials() {
  return kioskError('INVALID_CREDENTIALS', 'No pudimos validar la clave de checada.');
}

function requiresKioskPunchLocation(employee, type) {
  return employee.requiresPunchLocation === true && (type === 'CHECK_IN' || type === 'CHECK_OUT');
}

function kioskPunchLocationData(input) {
  if (!input.location) {
    if (input.withoutLocation === true) return { locationStatus: 'MISSING' };
    throw kioskError('LOCATION_REQUIRED', 'Obtén la ubicación o registra la checada sin ubicación para revisión.');
  }
  const { latitude, longitude, accuracyMeters } = input.location ?? {};
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      !Number.isFinite(accuracyMeters) || accuracyMeters < 0 || input.withoutLocation) {
    throw kioskError('VALIDATION_ERROR', 'Obtén la ubicación o registra la checada sin ubicación para revisión.');
  }
  return { locationStatus: 'CAPTURED', locationLatitude: latitude, locationLongitude: longitude, locationAccuracyMeters: accuracyMeters };
}

export async function getKioskPunchLocation(organizationId, punchId, db = prisma) {
  const punch = await db.kioskPunch.findFirst({
    where: { id: punchId, locationStatus: 'CAPTURED', employee: { clock: { organizationId } } },
    select: { locationLatitude: true, locationLongitude: true, locationAccuracyMeters: true },
  });
  if (!punch) throw kioskError('NOT_FOUND', 'La ubicación no está disponible.');
  return { latitude: punch.locationLatitude, longitude: punch.locationLongitude, accuracyMeters: punch.locationAccuracyMeters };
}

export async function getKioskPunchMapUrl(organizationId, punchId, db = prisma) {
  const { latitude, longitude } = await getKioskPunchLocation(organizationId, punchId, db);
  const map = new URL('https://www.google.com/maps/search/');
  map.searchParams.set('api', '1');
  map.searchParams.set('query', `${latitude},${longitude}`);
  return map.href;
}

function kioskPunchReviewFlags({ photoStatus, locationStatus }) {
  return {
    ...(photoStatus === 'MISSING' && { photoPendingReview: true }),
    ...(locationStatus === 'MISSING' && { locationPendingReview: true }),
  };
}

function punchKeyDigest(publicKey, punchKey) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET es obligatorio para el reloj checador.');
  return createHmac('sha256', secret).update(`kiosk-punch-key:v1:${publicKey}:${punchKey}`).digest('hex');
}

async function issuePunchKey(publicKey, save, nextKey = randomInt) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const punchKey = String(nextKey(1_000_000)).padStart(6, '0');
    try {
      const result = await save(punchKeyDigest(publicKey, punchKey));
      if (result) return { ...result, punchKey };
    } catch (error) {
      if (error.code !== 'P2002' || !error.meta?.target?.includes('punchKeyDigest')) throw error;
    }
  }
  throw kioskError('CONFLICT', 'No se pudo asignar una clave. Intenta de nuevo.');
}

function kioskShiftHours(input, label = '') {
  const startMinute = parseHmToMinute(input?.start);
  const endMinute = parseHmToMinute(input?.end);
  if (startMinute == null || endMinute == null) {
    throw kioskError('VALIDATION_ERROR', `Indica una hora válida de entrada y salida${label}.`);
  }
  const duration = (endMinute - startMinute + 1440) % 1440;
  if (duration === 0 || duration > WORK_SCHEDULE_MAX_DURATION_MINUTES) {
    throw kioskError('VALIDATION_ERROR', `El turno${label} debe durar entre 1 minuto y 16 horas.`);
  }
  return { startMinute, endMinute };
}

function kioskScheduleData(input) {
  const hours = kioskShiftHours(input);
  const toleranceMinutes = input.toleranceMinutes;
  if (!Number.isInteger(toleranceMinutes) || toleranceMinutes < 0 || toleranceMinutes > 120) {
    throw kioskError('VALIDATION_ERROR', WORK_SCHEDULE_TOLERANCE_MESSAGE);
  }
  const weekdays = parseWorkScheduleWeekdays(input.weekdays);
  const weekendHours = {};
  if (input.weekendHours !== undefined &&
      (!input.weekendHours || typeof input.weekendHours !== 'object' || Array.isArray(input.weekendHours))) {
    throw kioskError('VALIDATION_ERROR', 'Indica un horario de fin de semana válido.');
  }
  for (const [key, shift] of Object.entries(input.weekendHours ?? {})) {
    if ((key !== '6' && key !== '7') || !weekdays.includes(Number(key))) {
      throw kioskError('VALIDATION_ERROR', 'El horario especial requiere seleccionar sábado o domingo como día laboral.');
    }
    weekendHours[key] = kioskShiftHours(shift, key === '6' ? ' del sábado' : ' del domingo');
  }
  return { ...hours, toleranceMinutes, weekdayMask: encodeWeekdayMask(weekdays), weekendHours };
}

function kioskScheduleDto({ effectiveOn, weekdayMask, startMinute, endMinute, toleranceMinutes, weekendHours, shiftId, shiftName }) {
  return {
    effectiveOn: effectiveOn.toISOString().slice(0, 10),
    startMinute,
    endMinute,
    toleranceMinutes,
    weekdays: decodeWeekdayMask(weekdayMask),
    endsNextDay: endMinute < startMinute,
    weekendHours: weekendHours ?? {},
    ...(shiftId && { shiftId, shiftName }),
    ...(!weekdayMask && { rest: true }),
  };
}

function sameKioskSchedule(a, b) {
  return Boolean(a && b && ['weekdayMask', 'startMinute', 'endMinute', 'toleranceMinutes', 'weekendHours', 'shiftId', 'shiftName']
    .every(key => isDeepStrictEqual(a[key] ?? null, b[key] ?? null)));
}

export async function listKioskShifts(organizationId, db = prisma) {
  return db.kioskShift.findMany({
    where: { clock: { organizationId } }, orderBy: { name: 'asc' },
    select: { id: true, name: true, schedule: true },
  });
}

export async function saveKioskShift(organizationId, name, workSchedule, id, db = prisma) {
  const schedule = kioskScheduleData(workSchedule);
  for (let day = 0; day < 7; day++) checkShiftBoundary(schedule, schedule, addDaysToDateKey('2026-01-05', day));
  const clock = await db.kioskClock.findUnique({ where: { organizationId }, select: { id: true } });
  if (!clock) throw kioskError('NOT_FOUND', 'Activa primero el reloj checador.');
  try {
    if (id) {
      const { count } = await db.kioskShift.updateMany({ where: { id, clockId: clock.id }, data: { name, schedule } });
      if (!count) throw kioskError('NOT_FOUND', 'El turno seleccionado ya no está disponible.');
      return { id };
    }
    return await db.kioskShift.create({ data: { clockId: clock.id, name, schedule }, select: { id: true } });
  } catch (error) {
    if (error.code === 'P2002') throw kioskError('CONFLICT', 'Ya existe un turno con ese nombre.');
    throw error;
  }
}

function scheduledHours(schedule, date) {
  const weekday = new Date(date).getUTCDay() || 7;
  if (!(schedule?.weekdayMask & (1 << (weekday - 1)))) return null;
  return schedule.weekendHours?.[weekday] ?? schedule;
}

function checkShiftBoundary(previous, next, date, restDays = new Set()) {
  const priorDate = addDaysToDateKey(date, -1);
  if (restDays.has(date) || restDays.has(priorDate)) return;
  const prior = scheduledHours(previous, priorDate);
  const current = scheduledHours(next, date);
  if (current && prior && prior.endMinute < prior.startMinute && current.startMinute < prior.endMinute) {
    throw kioskError('CONFLICT', `Los turnos se empalman el ${date}. Mueve el cambio o programa un descanso.`);
  }
}

function kioskFutureRestDates(values, firstDate) {
  const rests = [...new Set(values)].sort();
  if (rests.some(date => date < firstDate || Number.isNaN(+new Date(date)) || new Date(date).toISOString().slice(0, 10) !== date)) {
    throw kioskError('VALIDATION_ERROR', 'Los descansos deben estar dentro de las fechas editables del horario.');
  }
  return rests;
}

async function buildKioskShiftPlan(db, clockId, plan, firstDate, previous, scheduled = [], rests = []) {
  const changes = [...plan.changes].sort((a, b) => a.date.localeCompare(b.date));
  let lastDate = firstDate;
  for (const change of changes) {
    if (change.date <= lastDate) throw kioskError('VALIDATION_ERROR', 'Cada cambio necesita una fecha distinta y posterior al inicio.');
    lastDate = change.date;
  }
  const assignments = [{ date: firstDate, shiftId: plan.shiftId }, ...changes];
  if (!assignments.at(-1).shiftId) throw kioskError('VALIDATION_ERROR', 'Programa el turno que seguirá después del descanso.');
  const ids = [...new Set(assignments.map(({ shiftId }) => shiftId).filter(Boolean))];
  const shifts = await db.kioskShift.findMany({ where: { clockId, id: { in: ids } } });
  const byId = new Map(shifts.map(shift => [shift.id, shift]));
  const restDays = new Set(rests);
  return assignments.map(({ date, shiftId }) => {
    const shift = byId.get(shiftId);
    if (shiftId && !shift) throw kioskError('NOT_FOUND', 'El turno seleccionado ya no está disponible.');
    const saved = scheduled.find(entry => entry.shiftId === shiftId && entry.effectiveOn.toISOString().slice(0, 10) === date);
    const snapshot = shiftId && (saved ?? (date === firstDate && previous?.shiftId === shiftId ? previous : null));
    const schedule = snapshot
      ? { startMinute: snapshot.startMinute, endMinute: snapshot.endMinute, toleranceMinutes: snapshot.toleranceMinutes,
        weekdayMask: snapshot.weekdayMask, weekendHours: snapshot.weekendHours, shiftId, shiftName: snapshot.shiftName }
      : shift
      ? { ...shift.schedule, shiftId: shift.id, shiftName: shift.name }
      : { weekdayMask: 0, startMinute: 0, endMinute: 0, toleranceMinutes: 0, weekendHours: {} };
    checkShiftBoundary(previous, schedule, date, restDays);
    previous = schedule;
    return { ...schedule, effectiveOn: new Date(date) };
  });
}

export async function getKioskClock(organizationId, db = prisma, now = new Date()) {
  const clock = await db.kioskClock.findUnique({
    where: { organizationId },
    select: {
      publicKey: true,
      timeZone: true,
      payrollWeekEnd: true,
      ...kioskEmployerIdentityFields,
      organization: { select: { name: true } },
      incidentReasons: true,
      employees: {
        orderBy: [{ fullName: 'asc' }, { code: 'asc' }],
        select: {
          ...employeeFields,
          ...employeeInspectionFields,
          employeePortalAccount: { select: { userNumber: true, isEnabled: true } },
          createdAt: true,
          restDates: true,
          punches: { select: punchFields, orderBy: kioskLatestPunchOrder, take: 1 },
          schedules: { orderBy: { effectiveOn: 'desc' } },
        },
      },
    },
  });
  if (!clock) return null;
  const { organization, ...clockData } = clock;
  const today = localDateKey(now, clock.timeZone);
  return {
    ...clockData,
    organizationName: organization?.name ?? '',
    today,
    exportLimits: KIOSK_EXPORT_LIMITS,
    employees: clock.employees.map(({ punches, schedules, restDates, employeePortalAccount, ...employee }) => {
      const versions = schedules.filter((schedule, index) => !sameKioskSchedule(schedule, schedules[index + 1])).map(kioskScheduleDto);
      const current = versions.find((version) => version.effectiveOn <= today) ?? null;
      const upcoming = versions.filter((version) => version.effectiveOn > today).reverse();
      return {
        ...employee,
        hasPortalAccess: employeePortalAccount?.isEnabled === true,
        portalUserNumber: employeePortalAccount?.userNumber ?? null,
        lastPunch: punches[0] ?? null,
        workSchedule: current,
        upcomingWorkSchedule: upcoming[0] ?? null,
        upcomingWorkSchedules: upcoming,
        previousWorkSchedules: current ? versions.filter(version => version.effectiveOn < current.effectiveOn) : [],
        restDates: (restDates ?? []).map(date => date.toISOString().slice(0, 10)).filter(date => date >= today),
      };
    }),
  };
}

export async function updateKioskEmployerIdentity(organizationId, identity, db = prisma) {
  const { count } = await db.kioskClock.updateMany({ where: { organizationId }, data: identity });
  if (!count) throw kioskError('NOT_FOUND', 'Activa primero el reloj checador.');
  return identity;
}

export async function updateKioskPayrollCalendar(organizationId, payrollWeekEnd, db = prisma) {
  if (payrollWeekEnd !== null && (!Number.isInteger(payrollWeekEnd) || payrollWeekEnd < 1 || payrollWeekEnd > 7)) {
    throw kioskError('VALIDATION_ERROR', 'Selecciona un día de cierre válido.');
  }
  const { count } = await db.kioskClock.updateMany({ where: { organizationId }, data: { payrollWeekEnd } });
  if (!count) throw kioskError('NOT_FOUND', 'Activa primero el reloj checador.');
  return { payrollWeekEnd };
}

export async function updateKioskIncidentReasons(organizationId, previous, reasons, db = prisma) {
  const incidentReasons = reasons.map((reason) => reason.normalize('NFC').trim().replace(/\s+/g, ' '));
  if (incidentReasons.length > KIOSK_INCIDENT_REASONS_LIMIT ||
      incidentReasons.some((reason) => reason.length < 3 || reason.length > KIOSK_INCIDENT_REASON_MAX_LENGTH)) {
    throw kioskError('VALIDATION_ERROR', 'Usa hasta 20 motivos, de 3 a 60 caracteres cada uno.');
  }
  const unique = new Set(incidentReasons.map((reason) => reason.toLocaleLowerCase('es-MX')));
  if (unique.size !== incidentReasons.length) {
    throw kioskError('VALIDATION_ERROR', 'Cada motivo debe tener un nombre distinto.');
  }
  const { count } = await db.kioskClock.updateMany({
    where: { organizationId, incidentReasons: { equals: previous } },
    data: { incidentReasons },
  });
  if (!count) throw kioskError('CONFLICT', 'El catálogo cambió. Actualiza el Reloj checador antes de volver a guardar.');
  return { incidentReasons };
}

export async function getKioskDailyAttendance(organizationId, requestedDay, db = prisma, now = new Date(), employeeId = null) {
  const clock = await db.kioskClock.findUnique({
    where: { organizationId },
    select: { id: true, timeZone: true },
  });
  if (!clock) throw kioskError('NOT_FOUND', 'Activa primero el reloj checador.');

  const today = localDateKey(now, clock.timeZone);
  const date = requestedDay ?? today;
  const dateCheck = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(dateCheck.valueOf()) ||
      dateCheck.toISOString().slice(0, 10) !== date || date > today || date < '1900-01-01') {
    throw kioskError('VALIDATION_ERROR', 'Elige una fecha válida hasta hoy.');
  }
  const nextDate = addDaysToDateKey(date, 1);
  const { start, end } = utcRangeForLocalDateInclusive(date, date, clock.timeZone);
  const nextEnd = date === today ? end : utcRangeForLocalDateInclusive(nextDate, nextDate, clock.timeZone).end;
  const [employees, previous] = await Promise.all([
    db.kioskEmployee.findMany({
      where: { clockId: clock.id, createdAt: { lt: end }, ...(employeeId && { id: employeeId }) },
      orderBy: [{ fullName: 'asc' }, { code: 'asc' }],
      select: {
        ...employeeFields,
        createdAt: true,
        restDates: true,
        schedules: {
          where: { effectiveOn: { lte: new Date(nextDate) } },
          orderBy: { effectiveOn: 'desc' },
          take: 3,
        },
        punches: {
          where: { recordedAt: { gte: start, lt: nextEnd, lte: now } },
          orderBy: kioskPunchOrder,
          select: {
            ...kioskAttendancePunchFields, id: true, photoStatus: true, locationStatus: true,
            locationAccuracyMeters: true,
            photo: { select: { punchId: true } },
          },
        },
        attendanceAdjustments: {
          where: {
            date: { gte: new Date(addDaysToDateKey(date, -1)), lte: new Date(nextDate) },
            createdAt: { lte: now },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { ...kioskAdjustmentFields, date: true },
        },
      },
    }),
    db.$queryRaw`
      SELECT employee."id", previous."type"::text AS "type"
      FROM "KioskEmployee" employee
      JOIN LATERAL (
        SELECT "type" FROM "KioskPunch"
        WHERE "employeeId" = employee."id" AND "recordedAt" < ${start}
        ORDER BY "recordedAt" DESC, "ordinal" DESC
        LIMIT 1
      ) previous ON previous."type" <> 'CHECK_OUT'
      WHERE employee."clockId" = ${clock.id} AND (${employeeId}::text IS NULL OR employee."id" = ${employeeId})
    `,
  ]);
  const priorByEmployee = new Map(previous.map(({ id, type }) => [id, type]));
  const atMinute = kioskMinuteLookup(clock.timeZone);
  const people = employees.flatMap((employee) => {
    const { punches: storedPunches, schedules, createdAt, restDates, attendanceAdjustments = [], ...person } = employee;
    const adjustments = attendanceAdjustments.filter((entry) => +entry.date === +dateCheck)
      .map(({ date: adjustmentDate, ...entry }) => entry);
    const overtime = adjustments.reduce((latest, entry) =>
      entry.overtimeRevision > (latest?.overtimeRevision ?? 0) ? entry : latest, null);
    const punchHistory = new Map();
    for (const { action, reason, note, actorName, createdAt: adjustedAt, changes } of attendanceAdjustments) {
      if (action === 'JUSTIFY' || !Array.isArray(changes)) continue;
      for (const { ordinal, recordedAt, previousAt } of changes) {
        if (!punchHistory.has(ordinal)) punchHistory.set(ordinal, []);
        punchHistory.get(ordinal).push({ action, reason, note, actorName, createdAt: adjustedAt, recordedAt, previousAt });
      }
    }
    const allPunches = storedPunches.map(({ id, photoStatus, photo, locationStatus, locationAccuracyMeters, ...punch }) => {
      if (punchHistory.has(punch.ordinal)) punch.history = punchHistory.get(punch.ordinal);
      if (locationStatus) punch.locationStatus = locationStatus;
      if (locationStatus === 'CAPTURED') {
        punch.locationPunchId = id;
        punch.locationAccuracyMeters = locationAccuracyMeters;
      }
      if (photoStatus === 'MISSING' || photoStatus === 'DELETED') return { ...punch, photoStatus };
      if (photoStatus === 'CAPTURED') {
        return photo
          ? { ...punch, photoStatus, photoPunchId: id }
          : { ...punch, photoStatus: 'EXPIRED' };
      }
      return punch;
    });
    const punches = allPunches.filter((punch) => punch.recordedAt < end);
    const priorType = priorByEmployee.get(person.id);
    if (!person.isActive && !priorType && !punches.length && !adjustments.length) return [];
    const lastType = punches.at(-1)?.type ?? priorType;
    const status = lastType === 'CHECK_OUT' ? 'OUT' : lastType === 'MEAL_OUT' ? 'MEAL' : lastType ? 'IN' : 'NO_PUNCHES';
    const attendance = kioskAttendanceForDay({ ...employee, punches: allPunches }, { date, nextStart: end, now, atMinute });
    return [{ ...person, status, carriedIn: Boolean(priorType), punches, attendance, adjustments, overtime }];
  });
  return { date, today, timeZone: clock.timeZone, asOf: now, nextDayAt: end, people };
}

export async function activateKioskClock(organizationId) {
  const timeZone = await resolveOrganizationIanaTimezone(organizationId);
  await prisma.kioskClock.createMany({
    data: [{ organizationId, timeZone, publicKey: randomBytes(24).toString('base64url') }],
    skipDuplicates: true,
  });
  return getKioskClock(organizationId);
}

export async function createKioskEmployee(organizationId, {
  code, fullName, curp, jobCategory, workSchedule, shiftPlan, requiresPunchPhoto = false, requiresPunchLocation = false,
}, db = prisma, nextKey = randomInt, now = () => new Date()) {
  const schedule = shiftPlan ? null : kioskScheduleData(workSchedule);
  const clock = await db.kioskClock.findUnique({
    where: { organizationId },
    select: { id: true, publicKey: true, timeZone: true },
  });
  if (!clock) throw kioskError('NOT_FOUND', 'Activa primero el reloj checador.');
  try {
    return await issuePunchKey(clock.publicKey, async (digest) => {
      const createdAt = now();
      const firstDate = localDateKey(createdAt, clock.timeZone);
      const rests = kioskFutureRestDates(shiftPlan?.restDates ?? [], firstDate);
      const schedules = shiftPlan
        ? await buildKioskShiftPlan(db, clock.id, shiftPlan, firstDate, undefined, [], rests)
        : { ...schedule, effectiveOn: new Date(firstDate) };
      const employee = await db.kioskEmployee.create({
        data: {
          clockId: clock.id, code, fullName: normalizeKioskEmployeeName(fullName), punchKeyDigest: digest, createdAt, requiresPunchPhoto, requiresPunchLocation,
          ...(curp !== undefined && { curp }),
          ...(jobCategory !== undefined && { jobCategory }),
          ...(rests.length && { restDates: rests.map(value => new Date(value)) }),
          schedules: { create: schedules },
        },
        select: employeeFields,
      });
      return { employee };
    }, nextKey);
  } catch (error) {
    if (error.code === 'P2002' && error.meta?.target?.includes('code')) {
      throw kioskError('CONFLICT', 'Ese número de colaborador ya está registrado.');
    }
    throw error;
  }
}

export async function updateKioskEmployeeShiftPlan(organizationId, employeeId, plan, db = prisma, now = () => new Date()) {
  return db.$transaction(async tx => {
    const [clock] = await tx.$queryRaw`
      SELECT clock."id", clock."timeZone", to_json(employee."restDates") AS "restDates" FROM "KioskEmployee" employee
      JOIN "KioskClock" clock ON clock."id" = employee."clockId"
      WHERE employee."id" = ${employeeId} AND clock."organizationId" = ${organizationId}
      FOR UPDATE OF employee
    `;
    if (!clock) throw kioskError('NOT_FOUND', 'No se encontró al colaborador.');
    const firstDate = addDaysToDateKey(localDateKey(now(), clock.timeZone), 1);
    const effectiveOn = new Date(firstDate);
    const prior = await tx.kioskEmployeeSchedule.findFirst({
      where: { employeeId, effectiveOn: { lt: effectiveOn } },
      orderBy: { effectiveOn: 'desc' },
    });
    const scheduled = await tx.kioskEmployeeSchedule.findMany({ where: { employeeId, effectiveOn: { gte: effectiveOn } } });
    const savedDates = clock.restDates ?? [];
    const rests = kioskFutureRestDates(plan.restDates ?? savedDates.filter(date => date >= firstDate), firstDate);
    const historicalRests = savedDates.filter(date => date < firstDate);
    const schedules = await buildKioskShiftPlan(tx, clock.id, plan, firstDate, prior, scheduled, [...historicalRests, ...rests]);
    const changes = schedules.filter((schedule, index) => !sameKioskSchedule(schedule, schedules[index - 1] ?? prior));
    await tx.kioskEmployeeSchedule.deleteMany({ where: { employeeId, effectiveOn: { gte: effectiveOn } } });
    if (changes.length) await tx.kioskEmployeeSchedule.createMany({ data: changes.map(schedule => ({ employeeId, ...schedule })) });
    if (plan.restDates) {
      await tx.kioskEmployee.update({
        where: { id: employeeId },
        data: { restDates: [...historicalRests, ...rests].map(date => new Date(date)) },
      });
    }
    return { workSchedule: kioskScheduleDto(schedules[0]) };
  }, { isolationLevel: 'ReadCommitted' });
}

export async function updateKioskEmployeeSchedule(organizationId, employeeId, workSchedule, db = prisma, now = () => new Date()) {
  const data = kioskScheduleData(workSchedule);
  return db.$transaction(async (tx) => {
    const [clock] = await tx.$queryRaw`
      SELECT clock."timeZone", to_json(employee."restDates") AS "restDates" FROM "KioskEmployee" employee
      JOIN "KioskClock" clock ON clock."id" = employee."clockId"
      WHERE employee."id" = ${employeeId} AND clock."organizationId" = ${organizationId}
      FOR UPDATE OF employee
    `;
    if (!clock) throw kioskError('NOT_FOUND', 'No se encontró al colaborador.');
    const today = localDateKey(now(), clock.timeZone);
    const effectiveOn = new Date(addDaysToDateKey(today, 1));
    const latest = await tx.kioskEmployeeSchedule.findFirst({
      where: { employeeId },
      orderBy: { effectiveOn: 'desc' },
    });
    if (workSchedule.weekendHours === undefined && latest?.weekendHours) {
      data.weekendHours = Object.fromEntries(Object.entries(latest.weekendHours)
        .filter(([day]) => (data.weekdayMask & (1 << (Number(day) - 1))) !== 0));
    }
    if (latest && Object.entries(data).every(([key, value]) => isDeepStrictEqual(latest[key], value))) {
      if (!latest.shiftId && latest.weekdayMask) return { workSchedule: kioskScheduleDto(latest) };
    }
    if (latest?.shiftId || latest?.weekdayMask === 0) {
      const prior = await tx.kioskEmployeeSchedule.findFirst({
        where: { employeeId, effectiveOn: { lt: effectiveOn } }, orderBy: { effectiveOn: 'desc' },
      });
      checkShiftBoundary(prior, data, effectiveOn.toISOString().slice(0, 10), new Set(clock.restDates ?? []));
      await tx.kioskEmployeeSchedule.deleteMany({ where: { employeeId, effectiveOn: { gte: effectiveOn } } });
      Object.assign(data, { shiftId: null, shiftName: null });
    }
    const schedule = await tx.kioskEmployeeSchedule.upsert({
      where: { employeeId_effectiveOn: { employeeId, effectiveOn } },
      create: { employeeId, effectiveOn, ...data },
      update: data,
    });
    return { workSchedule: kioskScheduleDto(schedule) };
  }, { isolationLevel: 'ReadCommitted' });
}

export async function updateKioskEmployee(organizationId, employeeId, change, db = prisma, nextKey = randomInt) {
  const where = { id: employeeId, clock: { organizationId } };
  if (change.renewKey) {
    const employee = await db.kioskEmployee.findFirst({
      where,
      select: { clock: { select: { publicKey: true } } },
    });
    if (!employee) throw kioskError('NOT_FOUND', 'No se encontró al colaborador.');
    return issuePunchKey(employee.clock.publicKey, async (digest) => {
      const { count } = await db.kioskEmployee.updateMany({
        where: { ...where, OR: [{ punchKeyDigest: null }, { punchKeyDigest: { not: digest } }] },
        data: { punchKeyDigest: digest },
      });
      if (count) return {};
      if (!(await db.kioskEmployee.findFirst({ where, select: { id: true } }))) {
        throw kioskError('NOT_FOUND', 'No se encontró al colaborador.');
      }
      return null;
    }, nextKey);
  }
  const { isActive, requiresPunchPhoto, requiresPunchLocation, code, fullName, curp, jobCategory } = change;
  const data = {
    ...(typeof isActive === 'boolean' && { isActive }),
    ...(typeof requiresPunchPhoto === 'boolean' && { requiresPunchPhoto }),
    ...(typeof requiresPunchLocation === 'boolean' && { requiresPunchLocation }),
    ...(typeof code === 'string' && { code }),
    ...(typeof fullName === 'string' && { fullName: normalizeKioskEmployeeName(fullName) }),
    ...(curp !== undefined && { curp }),
    ...(jobCategory !== undefined && { jobCategory }),
  };
  try {
    const { count } = await db.kioskEmployee.updateMany({ where, data });
    if (!count) throw kioskError('NOT_FOUND', 'No se encontró al colaborador.');
  } catch (error) {
    if (error.code === 'P2002' && error.meta?.target?.includes('code')) {
      throw kioskError('CONFLICT', 'Ese número de colaborador ya está registrado.');
    }
    throw error;
  }
  return { ok: true };
}

export async function getPublicKioskContext({ publicKey }, db = prisma) {
  const clock = await db.kioskClock.findFirst({
    where: { publicKey, organization: publicOrganization },
    select: { organization: { select: { name: true } } },
  });
  if (!clock) throw kioskError('NOT_FOUND', 'No se encontró el reloj checador.');
  return { organizationName: clock.organization.name };
}

async function matchEmployee(db, { publicKey, punchKey }) {
  const digest = punchKeyDigest(publicKey, punchKey);
  const employee = await db.kioskEmployee.findFirst({
    where: {
      punchKeyDigest: digest,
      isActive: true,
      clock: { publicKey, organization: publicOrganization },
    },
    select: { id: true, fullName: true, requiresPunchPhoto: true, requiresPunchLocation: true, clock: { select: { timeZone: true } } },
  });
  if (!employee) throw invalidCredentials();
  return { ...employee, digest };
}

export async function kioskPunchState(db, employeeId) {
  const where = { employeeId };
  const [latest, highestOrdinal] = await Promise.all([
    db.kioskPunch.findFirst({ where, select: punchFields, orderBy: kioskLatestPunchOrder }),
    db.kioskPunch.findFirst({ where, select: { ordinal: true }, orderBy: { ordinal: 'desc' } }),
  ]);
  return { latest, revision: highestOrdinal?.ordinal ?? 0 };
}

export async function identifyKioskEmployee(input, db = prisma) {
  const employee = await matchEmployee(db, input);
  const { latest, revision } = await kioskPunchState(db, employee.id);
  const actions = KIOSK_NEXT_PUNCH[latest?.type ?? 'CHECK_OUT'];
  return {
    fullName: employee.fullName,
    timeZone: employee.clock.timeZone,
    revision,
    actions,
    photoActions: actions.filter((type) => requiresKioskPunchPhoto(employee, type)),
    locationActions: actions.filter((type) => requiresKioskPunchLocation(employee, type)),
  };
}

export async function recordKioskPunch(input, db = prisma, now = () => new Date()) {
  const employee = await matchEmployee(db, input);
  return db.$transaction(async (tx) => {
    // Serializa checadas del mismo colaborador, incluso desde tablets distintas.
    const [locked] = await tx.$queryRaw`
      SELECT "punchKeyDigest", "isActive", "requiresPunchPhoto", "requiresPunchLocation"
      FROM "KioskEmployee" WHERE "id" = ${employee.id} FOR UPDATE
    `;
    if (!locked?.isActive || locked.punchKeyDigest !== employee.digest) throw invalidCredentials();

    const replay = await tx.kioskPunch.findUnique({
      where: { employeeId_requestId: { employeeId: employee.id, requestId: input.requestId } },
      select: { ...punchFields, originalRecordedAt: true, photoStatus: true, locationStatus: true },
    });
    if (replay && replay.type === input.type && replay.ordinal === input.revision + 1) {
      const { originalRecordedAt, photoStatus, locationStatus, ...effective } = replay;
      return {
        ...effective, recordedAt: originalRecordedAt ?? replay.recordedAt, timeZone: employee.clock.timeZone,
        ...kioskPunchReviewFlags({ photoStatus, locationStatus }),
      };
    }

    const { latest, revision } = await kioskPunchState(tx, employee.id);
    if (replay || revision !== input.revision || !KIOSK_NEXT_PUNCH[latest?.type ?? 'CHECK_OUT'].includes(input.type)) {
      throw kioskError('INVALID_STATE', 'La jornada cambió. Identifícate de nuevo para ver las acciones disponibles.');
    }

    const recordedAt = now();
    const photoData = requiresKioskPunchPhoto(locked, input.type) ? kioskPunchPhotoData(input) : {};
    const locationData = requiresKioskPunchLocation(locked, input.type) ? kioskPunchLocationData(input) : {};
    const punch = await tx.kioskPunch.create({
      data: {
        employeeId: employee.id,
        requestId: input.requestId,
        ordinal: revision + 1,
        type: input.type,
        recordedAt,
        ...photoData,
        ...locationData,
      },
      select: punchFields,
    });
    return { ...punch, timeZone: employee.clock.timeZone, ...kioskPunchReviewFlags({ ...photoData, ...locationData }) };
  }, { isolationLevel: 'ReadCommitted' });
}
