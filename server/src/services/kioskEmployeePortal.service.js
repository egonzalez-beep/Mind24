import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../db/client.js';
import { addDaysToDateKey, localDateKey, utcRangeForLocalDateInclusive } from './remoteWorkSessionHistory.service.js';
import { hashPassword } from './auth.service.js';

const REQUEST_DAYS = 15;
const HISTORY_DAYS = 30;
const PAGE_SIZE = 40;
const ACTIVATION_HOURS = 24;
const clarificationFields = {
  id: true, date: true, punchType: true, punchAt: true, message: true, createdAt: true,
  resolution: true, resolvedAt: true,
};
const portalEmployeeFields = {
  id: true, fullName: true, code: true, createdAt: true,
  clock: { select: { organizationId: true, timeZone: true, organization: { select: { name: true } } } },
};
const enabledOrganization = { blocked: false, empresaPortalEnabled: true };

function portalError(code, message) {
  return Object.assign(new Error(message), { code });
}

export async function setKioskEmployeePortalAccess(organizationId, employeeId, enabled, db = prisma, now = new Date()) {
  const employee = await db.kioskEmployee.findFirst({
    where: { id: employeeId, clock: { organizationId } }, select: { fullName: true },
  });
  if (!employee) throw portalError('NOT_FOUND', 'No se encontró al colaborador.');
  const where = { kioskEmployeeId: employeeId };
  if (!enabled) {
    await db.employeePortalAccount.updateMany({
      where: { ...where, organizationId },
      data: { isEnabled: false, passwordHash: null, activationCodeHash: null, activationExpiresAt: null, credentialVersion: { increment: 1 } },
    });
    return { enabled: false };
  }
  const activationCode = String(randomInt(10_000_000, 100_000_000));
  const activationCodeHash = await hashPassword(activationCode);
  const activationExpiresAt = new Date(+now + ACTIVATION_HOURS * 3_600_000);
  const credentials = { isEnabled: true, activationCodeHash, activationExpiresAt, passwordHash: null };
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const account = await db.employeePortalAccount.upsert({
        where,
        create: { ...where, organizationId, fullName: employee.fullName, userNumber: String(randomInt(100_000_000, 1_000_000_000)), ...credentials },
        update: { ...credentials, fullName: employee.fullName, credentialVersion: { increment: 1 } },
        select: { userNumber: true },
      });
      return { enabled: true, userNumber: account.userNumber, activationCode, activationExpiresAt };
    } catch (error) {
      if (error.code !== 'P2002') throw error;
    }
  }
  throw portalError('CONFLICT', 'No se pudo generar el acceso. Vuelve a intentarlo.');
}

export async function loadEmployeePortalAccount(session, db = prisma) {
  const account = await db.employeePortalAccount.findFirst({
    where: { ...session, isEnabled: true, organization: enabledOrganization, passwordHash: { not: null } },
    select: {
      id: true, fullName: true, organizationId: true,
      organization: { select: { name: true } }, kioskEmployee: { select: portalEmployeeFields },
    },
  });
  if (account?.kioskEmployee && account.kioskEmployee.clock.organizationId !== account.organizationId) {
    return { ...account, kioskEmployee: null };
  }
  return account;
}

export async function authenticateEmployeePortal(userNumber, password, db = prisma) {
  const account = await db.employeePortalAccount.findFirst({
    where: { userNumber, isEnabled: true, organization: enabledOrganization },
    select: { id: true, credentialVersion: true, passwordHash: true },
  });
  if (!account?.passwordHash || !(await bcrypt.compare(password, account.passwordHash))) {
    throw portalError('INVALID_CREDENTIALS', 'Revisa tu número de usuario y contraseña. Si es tu primera vez, activa tu cuenta.');
  }
  return { id: account.id, credentialVersion: account.credentialVersion };
}

export async function activateEmployeePortal(userNumber, activationCode, password, db = prisma, now = new Date()) {
  const account = await db.employeePortalAccount.findFirst({
    where: {
      userNumber, isEnabled: true, organization: enabledOrganization,
      passwordHash: null, activationExpiresAt: { gt: now },
    },
    select: { id: true, credentialVersion: true, activationCodeHash: true },
  });
  const invalidCode = () => portalError('INVALID_CREDENTIALS', 'Revisa tu número de usuario y código. Si caducó, pide uno nuevo a tu empresa.');
  if (!account?.activationCodeHash || !(await bcrypt.compare(activationCode, account.activationCodeHash))) throw invalidCode();
  const passwordHash = await hashPassword(password);
  const { count } = await db.employeePortalAccount.updateMany({
    where: {
      id: account.id, credentialVersion: account.credentialVersion, isEnabled: true, organization: enabledOrganization,
      passwordHash: null, activationExpiresAt: { gt: now }, activationCodeHash: account.activationCodeHash,
    },
    data: { passwordHash, activationCodeHash: null, activationExpiresAt: null, credentialVersion: { increment: 1 } },
  });
  if (!count) throw invalidCode();
  return { id: account.id, credentialVersion: account.credentialVersion + 1 };
}

function requestTiming(date, today) {
  const deadline = addDaysToDateKey(date, REQUEST_DAYS);
  return { deadline, canRequest: date <= today && today <= deadline };
}

const dateKey = date => date.toISOString().slice(0, 10);
const clarificationDto = item => ({ ...item, date: dateKey(item.date) });

export async function getKioskEmployeeHistory(employee, endDate, db = prisma, now = new Date()) {
  const { timeZone, organization } = employee.clock;
  const today = localDateKey(now, timeZone);
  const first = localDateKey(employee.createdAt, timeZone);
  const to = endDate ?? today;
  if (to > today || to < first) throw portalError('VALIDATION_ERROR', 'Elige un periodo de tu historial hasta hoy.');
  const pageStart = addDaysToDateKey(to, 1 - HISTORY_DAYS);
  const from = pageStart < first ? first : pageStart;
  const { start, end } = utcRangeForLocalDateInclusive(from, to, timeZone);
  const [punches, clarifications] = await Promise.all([
    db.kioskPunch.findMany({
      where: { employeeId: employee.id, recordedAt: { gte: start, lt: end, lte: now } },
      select: { id: true, type: true, recordedAt: true, originalRecordedAt: true, isManual: true },
      orderBy: [{ recordedAt: 'asc' }, { ordinal: 'asc' }],
    }),
    db.kioskAttendanceClarification.findMany({
      where: { employeeId: employee.id, date: { gte: new Date(from), lte: new Date(to) } },
      select: clarificationFields,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);
  const days = new Map();
  for (let date = to; date >= from; date = addDaysToDateKey(date, -1)) {
    days.set(date, { date, ...requestTiming(date, today), punches: [], clarifications: [] });
  }
  for (const punch of punches) {
    const date = localDateKey(punch.recordedAt, timeZone);
    const originalDate = localDateKey(punch.originalRecordedAt ?? punch.recordedAt, timeZone);
    days.get(date)?.punches.push({ ...punch, ...requestTiming(originalDate, today) });
  }
  for (const item of clarifications) days.get(dateKey(item.date))?.clarifications.push(clarificationDto(item));
  const next = addDaysToDateKey(to, HISTORY_DAYS);
  return {
    employee: { name: employee.fullName, code: employee.code }, organizationName: organization.name,
    timeZone, from, to, previousEnd: from > first ? addDaysToDateKey(from, -1) : null,
    nextEnd: to < today ? (next < today ? next : today) : null,
    days: [...days.values()],
  };
}

export async function requestKioskAttendanceClarification(employee, input, db = prisma, now = new Date()) {
  const { timeZone } = employee.clock;
  const today = localDateKey(now, timeZone);
  const uniqueKey = { employeeId: employee.id, requestId: input.requestId };
  const where = { employeeId_requestId: uniqueKey };
  const existing = await db.kioskAttendanceClarification.findUnique({ where, select: clarificationFields });
  if (existing) return clarificationDto(existing);
  if (input.date < localDateKey(employee.createdAt, timeZone) || input.date > today) {
    throw portalError('VALIDATION_ERROR', 'Elige una fecha de tu historial hasta hoy.');
  }
  const punch = input.punchId ? await db.kioskPunch.findFirst({
    where: { id: input.punchId, employeeId: employee.id },
    select: { id: true, type: true, recordedAt: true, originalRecordedAt: true },
  }) : null;
  if (input.punchId && (!punch || localDateKey(punch.recordedAt, timeZone) !== input.date)) {
    throw portalError('NOT_FOUND', 'No encontramos esa checada en el día seleccionado. Actualiza tu historial.');
  }
  const recordDate = punch ? localDateKey(punch.originalRecordedAt ?? punch.recordedAt, timeZone) : input.date;
  if (!requestTiming(recordDate, today).canRequest) {
    throw portalError('VALIDATION_ERROR', 'El plazo de 15 días para solicitar esta aclaración ya terminó.');
  }
  try {
    const saved = await db.kioskAttendanceClarification.create({
      data: {
        ...uniqueKey, date: new Date(input.date), message: input.message, createdAt: now,
        ...(punch && { punchId: punch.id, punchType: punch.type, punchAt: punch.recordedAt }),
      },
      select: clarificationFields,
    });
    return clarificationDto(saved);
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    const replay = await db.kioskAttendanceClarification.findUnique({ where, select: clarificationFields });
    if (!replay) throw error;
    return clarificationDto(replay);
  }
}

export async function listKioskAttendanceClarifications(organizationId, { resolved, page }, db = prisma) {
  const items = await db.kioskAttendanceClarification.findMany({
    where: { resolvedAt: resolved ? { not: null } : null, employee: { clock: { organizationId } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
    skip: (page - 1) * PAGE_SIZE,
    select: { ...clarificationFields, employee: { select: { fullName: true, code: true, clock: { select: { timeZone: true } } } } },
  });
  return { items: items.slice(0, PAGE_SIZE).map(clarificationDto), hasMore: items.length > PAGE_SIZE };
}

export async function resolveKioskAttendanceClarification(admin, id, resolution, db = prisma, now = new Date()) {
  const { count } = await db.kioskAttendanceClarification.updateMany({
    where: { id, resolvedAt: null, employee: { clock: { organizationId: admin.organizationId } } },
    data: { resolution, resolvedAt: now, resolvedById: admin.id },
  });
  if (!count) throw portalError('NOT_FOUND', 'La aclaración ya fue resuelta o no está disponible.');
  return { ok: true };
}
