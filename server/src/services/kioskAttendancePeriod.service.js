import { prisma } from '../db/client.js';
import { kioskAttendanceReportModel } from './kioskClockReport.service.js';
import { localDateKey } from './remoteWorkSessionHistory.service.js';

function periodError(code, message) {
  return Object.assign(new Error(message), { code });
}

function dates(period) {
  return { from: new Date(period.from), to: new Date(period.to) };
}

function summarize(model) {
  const issues = model.people.flatMap(person => person.days.flatMap(day => {
    const open = day.isOpen || day.inProgress;
    const labels = [...day.pendingIncidents];
    if (day.hasUnlinkedPunches) labels.push('Checada sin entrada identificada');
    if (open && !labels.includes('Checada incompleta')) labels.push('Jornada sin terminar');
    return labels.length ? [{
      date: day.dateKey, employeeId: person.employeeId, name: person.fullName, code: person.code, labels, open,
    }] : [];
  }));
  return { issues, open: issues.some(issue => issue.open) };
}

function periodState(entry) {
  if (!entry) return null;
  return {
    from: entry.from.toISOString().slice(0, 10),
    to: entry.to.toISOString().slice(0, 10),
    closedAt: entry.closedAt, history: [...entry.history].reverse(),
  };
}

function findPeriod(db, clockId, range) {
  return db.kioskAttendancePeriod.findUnique({
    where: { clockId_from_to: { clockId, ...range } },
    select: { from: true, to: true, closedAt: true, history: true },
  });
}

function overlapQuery(clockId, range) {
  return {
    where: { clockId, from: { lte: range.to }, to: { gte: range.from }, closedAt: { not: null } },
    orderBy: { from: 'asc' },
    select: { from: true, to: true, closedAt: true, history: true },
  };
}

export async function getClosedKioskAttendancePeriod(organizationId, date, db = prisma) {
  const day = new Date(date);
  const entry = await db.kioskAttendancePeriod.findFirst({
    where: { clock: { organizationId }, from: { lte: day }, to: { gte: day }, closedAt: { not: null } },
    select: { from: true, to: true },
  });
  return entry ? { from: entry.from.toISOString().slice(0, 10), to: entry.to.toISOString().slice(0, 10) } : null;
}

export async function reviewKioskAttendancePeriod(organizationId, period, db = prisma, now = new Date()) {
  const clock = await db.kioskClock.findUnique({ where: { organizationId }, select: { id: true, timeZone: true } });
  if (!clock) throw periodError('NOT_FOUND', 'Activa primero el reloj checador.');
  const model = await kioskAttendanceReportModel(organizationId, { mode: 'range', ...period }, db, now);
  const range = dates(period);
  const [entry, overlaps] = await Promise.all([
    findPeriod(db, clock.id, range),
    db.kioskAttendancePeriod.findMany(overlapQuery(clock.id, range)),
  ]);
  const closedRanges = overlaps.map(periodState);
  const issues = [];
  let settledCount = 0;
  for (const issue of summarize(model).issues) {
    if (entry?.closedAt || closedRanges.some(({ from, to }) => from <= issue.date && issue.date <= to)) {
      settledCount += issue.labels.length;
    } else {
      issues.push(issue);
    }
  }
  return {
    issues, settledCount, open: issues.some(issue => issue.open), rangeLabel: model.rangeLabel,
    timeZone: clock.timeZone,
    ended: period.to < localDateKey(now, clock.timeZone),
    period: periodState(entry),
    overlap: entry?.closedAt ? null : closedRanges[0] ?? null,
  };
}

export async function changeKioskAttendancePeriod(admin, input, db = prisma, now = () => new Date()) {
  return db.$transaction(async tx => {
    // The matching shared lock in adjustment writes orders a close against any in-flight correction.
    const [clock] = await tx.$queryRaw`
      SELECT "id", "timeZone" FROM "KioskClock" WHERE "organizationId" = ${admin.organizationId} FOR UPDATE
    `;
    if (!clock) throw periodError('NOT_FOUND', 'Activa primero el reloj checador.');
    const range = dates(input);
    const entry = await findPeriod(tx, clock.id, range);
    const history = entry?.history ?? [];
    const current = now();
    const event = { action: input.action, actorId: admin.id, actorName: admin.fullName, at: current.toISOString() };
    const key = { clockId_from_to: { clockId: clock.id, ...range } };
    if (input.action === 'reopen') {
      if (!entry?.closedAt) throw periodError('CONFLICT', 'Este periodo ya está abierto.');
      if (entry.closedAt.toISOString() !== input.closedAt) throw periodError('CONFLICT', 'Actualiza el periodo antes de reabrirlo.');
      return periodState(await tx.kioskAttendancePeriod.update({
        where: key, data: { closedAt: null, history: [...history, { ...event, reason: input.reason }] },
      }));
    }
    if (input.to >= localDateKey(current, clock.timeZone)) {
      throw periodError('CONFLICT', 'Solo se pueden cerrar periodos que ya terminaron.');
    }
    const model = await kioskAttendanceReportModel(admin.organizationId, { mode: 'range', from: input.from, to: input.to }, tx, current, {
      useClosed: false, captureEvidence: true,
    });
    if (await tx.kioskAttendancePeriod.findFirst(overlapQuery(clock.id, range))) {
      throw periodError('CONFLICT', 'El rango coincide con un periodo que ya está cerrado.');
    }
    const { issues, open } = summarize(model);
    if (open) throw periodError('CONFLICT', 'Completa las jornadas abiertas antes de cerrar el periodo.');
    if (issues.length && !input.acceptIncidents) {
      throw periodError('CONFLICT', 'Confirma que las incidencias pendientes deben quedar asentadas en el cierre.');
    }
    const data = {
      closedAt: current,
      snapshot: JSON.parse(JSON.stringify({ ...model, summaryNote: 'Corte cerrado. ' + model.summaryNote })),
      history: [...history, { ...event, incidentDays: issues.length }],
    };
    return periodState(await tx.kioskAttendancePeriod.upsert({
      where: key, update: data, create: { clockId: clock.id, ...range, ...data },
    }));
  }, { isolationLevel: 'ReadCommitted', timeout: 20_000 });
}
