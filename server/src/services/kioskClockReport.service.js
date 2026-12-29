import { prisma } from '../db/client.js';
import { addDaysToDateKey, localDateKey, localMidnightUtc } from './remoteWorkSessionHistory.service.js';
import {
  KIOSK_INCIDENTS, kioskAttendanceForDay, kioskAttendancePunchFields, kioskComparePunches, kioskMinuteLookup, kioskPunchOrder,
} from '../utils/kioskAttendance.util.js';
import { formatDurationEs, formatPunctualityWeekLabel, formatTimeEs, resolvePunctualityWeek } from '../utils/workforcePunctuality.util.js';
import { formatWeekdaySelection } from '../utils/workforceWorkSchedule.util.js';
import {
  buildWeeklyPunctualityReportDocument, formatPunctualityPdfDay, formatReportGeneratedAt,
  summarizePunctualityReports, weeklyPunctualityPdfOptions,
} from '../utils/workforcePunctualityReport.util.js';
import { renderHtmlToPdfBuffer } from './pdf.service.js';
import { kioskEmployerIdentityFields } from './kioskClock.service.js';
import { KIOSK_EXPORT_LIMITS, withKioskPdfSlot } from '../utils/kioskExportLimits.js';

const statusLabels = {
  ON_TIME: 'A tiempo',
  LATE: 'Retardo',
  ABSENT: 'Falta',
  INCOMPLETE: 'Checada incompleta',
  COMPLETED: 'Jornada cumplida',
  EARLY_EXIT: 'Salida anticipada',
  LATE_EXIT: 'Salida posterior al horario',
  REST_WORKED: 'Checada en descanso programado',
  UNSCHEDULED: 'Sin horario para este día',
  REST: 'Descanso',
  BEFORE_ENROLLMENT: 'Alta posterior al inicio',
  UNAVAILABLE: 'Horario por revisar',
};
const justifiedLabels = {
  ABSENT: 'Falta justificada',
  LATE: 'Retardo justificado',
  INCOMPLETE: 'Checada incompleta justificada',
  EARLY_EXIT: 'Salida anticipada justificada',
  LATE_EXIT: 'Salida posterior justificada',
  REST_WORKED: 'Checada en descanso justificada',
};
const punchLabels = {
  CHECK_IN: 'Entrada',
  MEAL_OUT: 'Salida a comer',
  MEAL_IN: 'Regreso de comer',
  CHECK_OUT: 'Salida',
};

function measuredTime(punches, attendance) {
  let sessionStart = null;
  let workStart = null;
  let workedMs = null;
  let coveredMs = 0;
  const addCoverage = (until) => {
    if (sessionStart == null || attendance.kind !== 'PLANNED') return;
    coveredMs += Math.max(0, Math.min(+until, +attendance.endAt) - Math.max(+sessionStart, +attendance.startAt));
  };
  for (const { type, recordedAt } of punches) {
    if (type === 'CHECK_IN') sessionStart = recordedAt;
    if (type === 'CHECK_IN' || type === 'MEAL_IN') {
      workStart = recordedAt;
    } else if (workStart != null) {
      workedMs = (workedMs ?? 0) + (+recordedAt - +workStart);
      workStart = null;
    }
    if (type === 'CHECK_OUT') {
      addCoverage(recordedAt);
      sessionStart = null;
    }
  }
  if (sessionStart != null) addCoverage(punches.at(-1).recordedAt);
  return { workedMs, coveredMs };
}

function reportIncidentLabel(flag, attendance, justification) {
  const label = justification ? justifiedLabels[flag] : statusLabels[flag];
  const minutes = flag === 'EARLY_EXIT' && attendance.earlyExitMinutes !== undefined
    ? ' (' + (attendance.earlyExitMinutes === 0 ? '<1' : attendance.earlyExitMinutes) + ' min)' : '';
  const reason = justification?.isCatalogReason ? ' · ' + justification.reason : '';
  return label + minutes + reason;
}

function dayStatus(attendance, owned, now, justified) {
  const last = owned.at(-1);
  if (attendance.kind !== 'PLANNED') {
    const progress = last
      ? last.type === 'CHECK_OUT' ? ' · Salida registrada' : ' · Sin salida registrada'
      : '';
    const restWork = attendance.flags.includes('REST_WORKED')
      ? ' · ' + reportIncidentLabel('REST_WORKED', attendance, justified.get('REST_WORKED'))
      : '';
    return { status: attendance.kind, label: statusLabels[attendance.kind] + progress + restWork };
  }
  const flags = attendance.flags.filter((flag) => flag !== 'ON_TIME' || !attendance.flags.includes('COMPLETED'));
  const status = flags.includes('INCOMPLETE') ? 'INCOMPLETE' : flags[0] || 'PENDING';
  const labels = flags.map((flag) => reportIncidentLabel(flag, attendance, justified.get(flag)));
  if (!last && !flags.length) labels.push('Pendiente');
  if (last && last.type !== 'CHECK_OUT' && now < attendance.endAt) labels.push('En curso');
  if (last?.type === 'CHECK_OUT' && !flags.some((flag) => ['COMPLETED', 'EARLY_EXIT', 'LATE_EXIT'].includes(flag))) {
    labels.push('Salida registrada');
  }
  return { status, label: labels.join(' · ') };
}

function buildReportDay(window, attendance, otherPunches, justified, overtime, punchChanges, context) {
  const { timeZone, punchTime, now, captureEvidence } = context;
  const { dateKey, end } = window;
  const owned = attendance.punches;
  const last = owned.at(-1);
  const { workedMs, coveredMs } = measuredTime(owned, attendance);
  const { status, label } = dayStatus(attendance, owned, now, justified);
  const entry = [];
  const exit = [];
  const meal = [];
  const punches = [...owned, ...otherPunches].sort(kioskComparePunches);
  const punchDetails = { entry: [], exit: [], meal: [] };
  const localStamp = (instant) => `${localDateKey(instant, timeZone)} ${punchTime.format(instant)}`;
  for (const { type, ordinal, recordedAt, originalRecordedAt, isManual } of punches) {
    const annotation = (isManual ? ' (manual)' : '') + (originalRecordedAt ? ' (corregida)' : '');
    const time = punchTime.format(recordedAt) + (recordedAt >= end ? ' (+1 día)' : '');
    switch (type) {
      case 'CHECK_IN': entry.push(time + annotation); break;
      case 'MEAL_IN': meal.push('Regreso ' + time + annotation); break;
      case 'MEAL_OUT': meal.push('Salida ' + time + annotation); break;
      case 'CHECK_OUT': exit.push(time + annotation); break;
    }
    const field = type === 'CHECK_IN' ? 'entry' : type === 'CHECK_OUT' ? 'exit' : 'meal';
    const adjustment = punchChanges.get(ordinal);
    punchDetails[field].push({
      label: field === 'meal' ? punchLabels[type] : null,
      time,
      original: isManual ? null : localStamp(originalRecordedAt ?? recordedAt),
      manual: isManual ? localStamp(originalRecordedAt ?? recordedAt) : null,
      adjusted: originalRecordedAt ? localStamp(recordedAt) : null,
      reason: adjustment?.recordedAt === recordedAt.toISOString() ? adjustment.reason : null,
    });
  }
  const isOpen = last && last.type !== 'CHECK_OUT';
  const weekday = new Date(dateKey).getUTCDay() || 7;
  const planned = attendance.kind === 'PLANNED';
  const coverage = planned && (attendance.flags.includes('ABSENT') ||
    (last && (!isOpen || now >= attendance.endAt)))
    ? Math.min(1, coveredMs / (+attendance.endAt - +attendance.startAt))
    : null;
  const expected = planned
    ? formatTimeEs(attendance.startAt, timeZone) + '–' + formatTimeEs(attendance.endAt, timeZone) +
      (attendance.endAt >= end ? ' (+1 día)' : '')
    : null;
  const photoRefs = captureEvidence ? punches.flatMap((punch) => {
    if (punch.photoStatus !== 'CAPTURED' || !punch.id) return [];
    const capturedAt = punch.originalRecordedAt ?? punch.recordedAt;
    const time = punchTime.format(capturedAt);
    const date = localDateKey(capturedAt, timeZone);
    const captureLabel = date === dateKey ? time
      : date === addDaysToDateKey(dateKey, 1) ? time + ' (+1 día)'
      : date + ' · ' + time;
    return [{
      label: punchLabels[punch.type] + ' · ' + captureLabel,
      punchId: punch.id,
    }];
  }) : null;
  return {
    dateKey, weekday, status, expected, coverage,
    inProgress: planned && now < attendance.endAt,
    hasUnlinkedPunches: otherPunches.length > 0,
    workedMinutes: workedMs == null ? null : Math.floor(workedMs / 60_000),
    overtimeMinutes: overtime?.overtimeMinutes || null,
    overtimeReason: overtime?.overtimeMinutes ? overtime.reason : null,
    isOpen: Boolean(isOpen),
    lateMinutes: attendance.lateMinutes,
    pendingIncidents: attendance.flags.filter((flag) => KIOSK_INCIDENTS.includes(flag) && !justified.has(flag))
      .map((flag) => reportIncidentLabel(flag, attendance)),
    justifiedIncidents: [...justified].map(([flag, entry]) =>
      reportIncidentLabel(flag, attendance, entry) + (attendance.flags.includes(flag) ? '' : ' (historial)')),
    punchDetails,
    ...(captureEvidence && { photoRefs }),
    onTime: attendance.flags.includes('ON_TIME'),
    late: attendance.flags.includes('LATE'),
    absent: attendance.flags.includes('ABSENT'),
    cells: {
      day: formatPunctualityPdfDay(dateKey, weekday),
      entry: entry.length ? entry : '—',
      exit: exit.length ? exit : '—',
      worked: workedMs == null ? '—' : formatDurationEs(workedMs / 1000) + (isOpen ? ' (parcial)' : ''),
      late: attendance.lateMinutes === undefined ? '—' : attendance.lateMinutes === 0 ? '<1 min' : `${attendance.lateMinutes} min`,
      status: label + (otherPunches.length ? ' · Checada sin entrada identificada' : '') +
        (justified.size && !attendance.flags.some((flag) => justified.has(flag)) ? ' · Justificación en historial' : ''),
      meal,
      overtime: overtime?.overtimeMinutes ? [formatDurationEs(overtime.overtimeMinutes * 60), overtime.reason] : '—',
    },
  };
}

function reportPerson(employee, windows, context) {
  const records = windows.map((window) => {
    const punches = employee.punches.filter((punch) => punch.recordedAt >= window.start && punch.recordedAt < window.followingEnd);
    return kioskAttendanceForDay({ ...employee, punches }, {
      date: window.dateKey, nextStart: window.end, now: context.now, atMinute: context.atMinute,
    });
  });
  const claimed = new Set(records.flatMap((attendance) => attendance.punches.map(({ ordinal }) => ordinal)));
  const justifications = new Map();
  const overtimeByDate = new Map();
  const punchChanges = new Map();
  for (const adjustment of employee.attendanceAdjustments ?? []) {
    if (adjustment.action === 'ADD_PUNCH' || adjustment.action === 'EDIT_PUNCH') {
      for (const change of adjustment.changes ?? []) {
        punchChanges.set(change.ordinal, {
          reason: adjustment.isCatalogReason ? adjustment.reason : null,
          recordedAt: change.recordedAt,
        });
      }
      continue;
    }
    const date = adjustment.date.toISOString().slice(0, 10);
    if (adjustment.action === 'SET_OVERTIME') {
      if (adjustment.overtimeRevision > (overtimeByDate.get(date)?.overtimeRevision ?? 0)) {
        overtimeByDate.set(date, adjustment);
      }
      continue;
    }
    if (!justifications.has(date)) justifications.set(date, new Map());
    justifications.get(date).set(adjustment.incident, adjustment);
  }
  const days = windows.slice(1).flatMap((window, i) => {
    const attendance = records[i + 1];
    const otherPunches = employee.punches.filter((punch) =>
      !claimed.has(punch.ordinal) && punch.recordedAt >= window.start && punch.recordedAt < window.end);
    const justified = justifications.get(window.dateKey) ?? new Map();
    const overtime = overtimeByDate.get(window.dateKey);
    if (!attendance.punches.length && !otherPunches.length && !justified.size && !overtime?.overtimeMinutes &&
      (!employee.isActive || employee.createdAt >= window.end)) return [];
    return [buildReportDay(window, attendance, otherPunches, justified, overtime, punchChanges, context)];
  });
  if (!days.length) return null;
  const hours = new Map();
  for (const day of days) {
    if (!day.expected) continue;
    if (!hours.has(day.expected)) hours.set(day.expected, []);
    hours.get(day.expected).push(day.weekday);
  }
  const evaluated = days.filter((day) => day.onTime || day.late || day.absent);
  const coverage = days.filter((day) => day.coverage != null);
  return {
    employeeId: employee.id,
    fullName: employee.fullName,
    code: employee.code,
    timeZone: context.timeZone,
    scheduleLabel: [...hours].map(([time, weekdays]) => `${formatWeekdaySelection(weekdays)} · ${time}`).join(' | '),
    days,
    summary: {
      punctualityPct: evaluated.length ? Math.round(100 * evaluated.filter((day) => day.onTime).length / evaluated.length) : null,
      expectedCoveragePct: coverage.length ? Math.round(100 * coverage.reduce((sum, day) => sum + day.coverage, 0) / coverage.length) : null,
      lateDays: days.filter((day) => day.late).length,
    },
  };
}

function invalidPeriod(message) {
  return Object.assign(new Error(message), { code: 'VALIDATION_ERROR' });
}

function validCivilDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1900-01-01') return false;
  const midnight = new Date(date);
  return Number.isFinite(+midnight) && midnight.toISOString().slice(0, 10) === date;
}

function resolveReportPeriod(period, clock, now) {
  const today = localDateKey(now, clock.timeZone);
  if (period.mode === 'range') {
    const { from, to } = period;
    if (!validCivilDate(from) || !validCivilDate(to) || from > to || to > today) {
      throw invalidPeriod('Elige un rango válido hasta hoy.');
    }
    return { from, to };
  }
  if (!validCivilDate(period.date)) throw invalidPeriod('Selecciona una fecha válida.');
  if (period.mode === 'payroll') {
    if (clock.payrollWeekEnd == null) throw invalidPeriod('Configura primero el día de cierre de nómina.');
    if (period.date > today) throw invalidPeriod('Selecciona una fecha hasta hoy.');
    const weekday = new Date(period.date).getUTCDay() || 7;
    const close = addDaysToDateKey(period.date, (clock.payrollWeekEnd - weekday + 7) % 7);
    return { from: addDaysToDateKey(close, -6), to: close < today ? close : today };
  }
  const { weekStart, weekEnd, future } = resolvePunctualityWeek(period.date, clock.timeZone, now);
  if (future) throw invalidPeriod('No puedes descargar una semana futura.');
  return { from: weekStart, to: weekEnd < today ? weekEnd : today, week: true };
}

function reportSnapshot(snapshot, employeeIds) {
  if (!employeeIds) return snapshot;
  const selected = new Set(employeeIds);
  const people = snapshot.people.filter(({ employeeId }) => selected.has(employeeId));
  return {
    ...snapshot,
    people,
    summary: summarizePunctualityReports(people),
    showMealColumn: snapshot.showMealColumn && people.some(({ days }) => days.some(({ cells }) => cells.meal?.length)),
  };
}

function mergeClosedReportPhotos(snapshot, people = []) {
  const evidence = new Map(people.map(({ employeeId, days }) =>
    [employeeId, new Map(days.map(day => [day.dateKey, day.photoRefs]))]));
  const hasUnidentifiedPeople = snapshot.people.some(person => !person.employeeId);
  return {
    ...snapshot,
    ...(hasUnidentifiedPeople && {
      summaryNote: [
        snapshot.summaryNote,
        'Se omitieron fotos de registros antiguos cuya identidad no se pudo verificar.',
      ].filter(Boolean).join(' '),
    }),
    people: snapshot.people.map(person => ({
      ...person,
      days: person.days.map(day => ({
        ...day,
        photoRefs: person.employeeId ? day.photoRefs ?? evidence.get(person.employeeId)?.get(day.dateKey) ?? [] : [],
      })),
    })),
  };
}

export async function kioskAttendanceReportModel(organizationId, period, db, now, {
  captureEvidence = false, useClosed = true, exportFormat, employeeIds,
} = {}) {
  const clock = await db.kioskClock.findUnique({
    where: { organizationId },
    select: { id: true, timeZone: true, payrollWeekEnd: true, organization: { select: { name: true } } },
  });
  if (!clock) {
    throw Object.assign(new Error('Activa primero el reloj checador.'), { code: 'NOT_FOUND' });
  }
  const { timeZone } = clock;
  const { from, to, week } = resolveReportPeriod(period, clock, now);
  const dayCount = (+new Date(to) - +new Date(from)) / 86_400_000 + 1;
  if (!exportFormat && dayCount > 366) throw invalidPeriod('Elige un periodo de hasta 366 días.');
  if (exportFormat) {
    const maxDays = exportFormat === 'csv' ? KIOSK_EXPORT_LIMITS.csvDays
      : captureEvidence ? KIOSK_EXPORT_LIMITS.photoDays : KIOSK_EXPORT_LIMITS.pdfDays;
    if (dayCount > maxDays) {
      throw invalidPeriod(captureEvidence
        ? `Los reportes con fotografías admiten un máximo de ${maxDays} días. Reduce el periodo o desactiva las fotografías.`
        : `El periodo no puede superar ${maxDays} días. Selecciona un rango más corto.`);
    }
    if (employeeIds) {
      employeeIds = [...new Set(employeeIds)];
      const matching = await db.kioskEmployee.count({ where: { clockId: clock.id, id: { in: employeeIds } } });
      if (!employeeIds.length || matching !== employeeIds.length) {
        throw invalidPeriod('La selección contiene colaboradores que no pertenecen a este reloj.');
      }
    }
  }
  const closed = useClosed && await db.kioskAttendancePeriod.findFirst({
    where: { clockId: clock.id, from: new Date(from), to: new Date(to), closedAt: { not: null } },
    select: { snapshot: true },
  });
  const snapshot = closed ? reportSnapshot(closed.snapshot, employeeIds) : null;
  if (snapshot && !captureEvidence) return snapshot;
  const legacyIds = snapshot?.people.filter(person =>
    person.employeeId && person.days.some(day => !Array.isArray(day.photoRefs))).map(person => person.employeeId);
  if (legacyIds?.length === 0) return mergeClosedReportPhotos(snapshot);
  const scopedIds = legacyIds ?? employeeIds;
  const boundaries = Array.from({ length: dayCount + 3 }, (_, index) => {
    const dateKey = addDaysToDateKey(from, index - 1);
    return { dateKey, start: localMidnightUtc(dateKey, timeZone) };
  });
  const windows = boundaries.slice(0, -2)
    .map((day, i) => ({ ...day, end: boundaries[i + 1].start, followingEnd: boundaries[i + 2].start }));
  const { dateKey: lastDate, end, followingEnd } = windows.at(-1);
  const employees = await db.kioskEmployee.findMany({
    where: {
      clockId: clock.id, createdAt: { lt: end, lte: now },
      ...(scopedIds && { id: { in: scopedIds } }),
    },
    orderBy: [{ fullName: 'asc' }, { code: 'asc' }],
    select: {
      id: true, fullName: true, code: true, isActive: true, createdAt: true, restDates: true,
      schedules: { where: { effectiveOn: { lte: new Date(addDaysToDateKey(lastDate, 1)) } }, orderBy: { effectiveOn: 'desc' } },
      punches: {
        where: { recordedAt: { gte: windows[0].start, lt: followingEnd, lte: now } },
        orderBy: kioskPunchOrder,
        select: captureEvidence
          ? { ...kioskAttendancePunchFields, id: true, photoStatus: true }
          : kioskAttendancePunchFields,
      },
      attendanceAdjustments: {
        where: {
          action: { in: ['JUSTIFY', 'SET_OVERTIME', 'ADD_PUNCH', 'EDIT_PUNCH'] },
          date: { gte: new Date(windows[0].dateKey), lte: new Date(addDaysToDateKey(lastDate, 1)) },
          createdAt: { lte: now },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { date: true, action: true, incident: true, reason: true, isCatalogReason: true, overtimeMinutes: true, overtimeRevision: true, changes: true },
      },
    },
  });
  const punchTime = new Intl.DateTimeFormat('es-MX', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const context = { timeZone, punchTime, now, captureEvidence, atMinute: kioskMinuteLookup(timeZone) };
  const people = employees.map((employee) => reportPerson(employee, windows, context)).filter(Boolean);
  const dateFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeZone: 'UTC' });
  const rangeLabel = from === to ? dateFormat.format(new Date(from)) : dateFormat.formatRange(new Date(from), new Date(to));
  const model = {
    from, to, rangeLabel,
    organizationName: clock.organization.name,
    weekLabel: week ? formatPunctualityWeekLabel(from, timeZone) : rangeLabel,
    generatedAtLabel: formatReportGeneratedAt(now, timeZone),
    summary: summarizePunctualityReports(people),
    summaryNote: 'La cobertura mide cuánto del horario previsto respaldan las checadas. El tiempo trabajado descuenta la comida registrada. Los indicadores reflejan las checadas, incluidas las incidencias justificadas. El tiempo extra se registra por separado.',
    showMealColumn: people.some(({ days }) => days.some(({ cells }) => cells.meal.length > 0)),
    showOvertimeColumn: true,
    people,
  };
  return snapshot ? mergeClosedReportPhotos(snapshot, people) : model;
}

async function loadReportPhotos(organizationId, model, db) {
  const requested = new Map();
  for (const { employeeId, days } of model.people) {
    if (!employeeId) continue;
    for (const day of days) {
      for (const { punchId } of day.photoRefs ?? []) requested.set(punchId, employeeId);
    }
  }
  const photos = new Map();
  if (requested.size) {
    const pairs = JSON.stringify([...requested].map(([punchId, employeeId]) => ({ punchId, employeeId })));
    const { photoCount, photoBytes } = KIOSK_EXPORT_LIMITS;
    const [budget] = await db.$queryRaw`
      SELECT count(*) AS "count", COALESCE(sum(sized.bytes), 0) AS "bytes", array_agg(sized.id) AS "ids"
      FROM (
        SELECT punch.id, octet_length(photo."jpeg") AS bytes
        FROM jsonb_to_recordset(${pairs}::jsonb) AS req("punchId" text, "employeeId" text)
        JOIN "KioskPunch" punch ON punch.id = req."punchId" AND punch."employeeId" = req."employeeId"
        JOIN "KioskEmployee" employee ON employee.id = punch."employeeId"
        JOIN "KioskClock" clock ON clock.id = employee."clockId"
        JOIN "KioskPunchPhoto" photo ON photo."punchId" = punch.id
        WHERE clock."organizationId" = ${organizationId} AND punch."photoStatus" = 'CAPTURED'
        LIMIT ${photoCount + 1}
      ) AS sized
    `;
    if (Number(budget.count) > photoCount || Number(budget.bytes) > photoBytes) {
      throw invalidPeriod(`El reporte supera el límite de fotografías (${photoCount} fotos o ${photoBytes / (1024 * 1024)} MiB). Reduce el periodo o selecciona menos colaboradores.`);
    }
    // Photo bytes are immutable after the punch is created. Deleted photos can only reduce this budget.
    const rows = budget.ids?.length ? await db.kioskPunchPhoto.findMany({
      where: {
        punch: { photoStatus: 'CAPTURED', employee: { clock: { organizationId } } },
        OR: budget.ids.map(punchId => ({ punchId, punch: { employeeId: requested.get(punchId) } })),
      },
      select: { punchId: true, jpeg: true },
    }) : [];
    for (const { punchId, jpeg } of rows) photos.set(punchId, Buffer.from(jpeg).toString('base64'));
  }
  return {
    ...model,
    people: model.people.map(person => ({
      ...person,
      includePhotos: Boolean(person.employeeId),
      days: person.days.map(day => ({
        ...day,
        photos: person.employeeId ? (day.photoRefs ?? []).flatMap(({ punchId, label }) =>
          requested.get(punchId) === person.employeeId && photos.has(punchId) ? [{ label, jpegBase64: photos.get(punchId) }] : []) : [],
      })),
    })),
  };
}

function withOrdinaryTime(model) {
  return {
    ...model,
    people: model.people.map(person => ({
      ...person,
      days: person.days.map(day => {
        const extra = day.overtimeMinutes ?? 0;
        const complete = Number.isInteger(day.workedMinutes) && !day.isOpen && !day.hasUnlinkedPunches;
        return {
          ...day,
          ordinaryMinutes: complete && extra <= day.workedMinutes ? day.workedMinutes - extra : null,
          ordinaryReview: complete && extra > day.workedMinutes,
        };
      }),
    })),
  };
}

async function withInspectionIdentity(organizationId, model, issuedBy, db, now) {
  const clock = await db.kioskClock.findUnique({
    where: { organizationId },
    select: { id: true, timeZone: true, ...kioskEmployerIdentityFields },
  });
  if (!clock) throw Object.assign(new Error('Activa primero el reloj checador.'), { code: 'NOT_FOUND' });
  const { employerLegalName, employerRfc, employerRegistration } = clock;
  const employer = [];
  if (!employerLegalName) employer.push('Nombre legal o razón social');
  if (!employerRfc && !employerRegistration) employer.push('RFC o registro patronal');

  const ids = model.people.flatMap(person => person.employeeId ? [person.employeeId] : []);
  const records = ids.length ? await db.kioskEmployee.findMany({
    where: { clockId: clock.id, id: { in: ids } },
    select: { id: true, curp: true, jobCategory: true },
  }) : [];
  const identities = new Map(records.map(record => [record.id, record]));
  const employees = [];
  const people = model.people.map(person => {
    const identity = identities.get(person.employeeId);
    const missing = [];
    if (!identity?.curp) missing.push('CURP');
    if (!identity?.jobCategory) missing.push('Puesto o categoría');
    if (missing.length) employees.push({ name: person.fullName, code: person.code, missing });
    return { ...person, curp: identity?.curp, jobCategory: identity?.jobCategory };
  });
  if (employer.length || employees.length) {
    throw Object.assign(invalidPeriod('Completa los datos indicados para descargar el reporte de inspección.'), {
      details: { inspection: { employer, employees } },
    });
  }

  return {
    ...model,
    people,
    generatedAtLabel: formatReportGeneratedAt(now, clock.timeZone),
    inspectionIdentity: { employerLegalName, employerRfc, employerRegistration, issuedBy, issuedAt: now.toISOString() },
  };
}

async function exportModel(organizationId, period, db, now) {
  const captureEvidence = period.format === 'pdf' && period.includePhotos === true;
  let model = withOrdinaryTime(await kioskAttendanceReportModel(organizationId, period, db, now, {
    captureEvidence, exportFormat: period.format, employeeIds: period.employeeIds,
  }));
  if (period.inspection) model = await withInspectionIdentity(organizationId, model, period.issuedBy, db, now);
  return captureEvidence ? loadReportPhotos(organizationId, model, db) : model;
}

export async function prepareKioskWeekReport(organizationId, week, db = prisma, now = new Date(), options = {}) {
  const model = await exportModel(organizationId, { ...options, mode: 'week', date: week, format: 'pdf' }, db, now);
  return { ...model, html: buildWeeklyPunctualityReportDocument({ ...model, useAttendancePunchLabels: true }), filename: `mind24-checadas-${model.from}.pdf` };
}

const csvPunchGroups = [['entry', 'Entrada'], ['exit', 'Salida'], ['meal', 'Comida']];
const csvPunchFields = [
  ['original', 'checada original'], ['adjusted', 'hora ajustada'],
  ['manual', 'hora agregada manualmente'], ['reason', 'motivo del ajuste'],
];

function csvCell(value) {
  const raw = Array.isArray(value) ? value.join(' | ') : String(value ?? '');
  const text = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(raw) ? "'" + raw : raw;
  return '"' + text.replaceAll('"', '""') + '"';
}

export async function prepareKioskPeriodReport(organizationId, period, db = prisma, now = new Date()) {
  const { format } = period;
  const model = await exportModel(organizationId, period, db, now);
  const inspection = model.inspectionIdentity;
  const filename = `mind24-checadas-${model.from}-${model.to}.${format}`;
  if (format === 'pdf') {
    const html = buildWeeklyPunctualityReportDocument({
      ...model,
      useAttendancePunchLabels: true,
      title: inspection ? 'Registro electrónico de jornada laboral' : 'Reporte de asistencia y puntualidad',
      weekLabel: model.rangeLabel,
      emptyLabel: 'No hay colaboradores para este periodo.',
    });
    return { filename, html };
  }
  const rows = [[
    'Número de empleado', 'Colaborador', 'Fecha de jornada', 'Zona horaria', 'Turno previsto',
    'Entradas', 'Salidas', 'Comida', 'Minutos trabajados', 'Tiempo parcial', 'Minutos de retardo', 'Estado',
    'Incidencias pendientes', 'Incidencias justificadas', 'Minutos de tiempo extra', 'Etiqueta de tiempo extra',
    ...csvPunchGroups.flatMap(([, label]) => csvPunchFields.map(([, field]) => `${label} - ${field}`)),
    'Minutos ordinarios', 'Nota del desglose',
    ...(inspection ? [
      'Nombre legal o razón social', 'RFC', 'Registro patronal', 'CURP', 'Puesto o categoría', 'Emitido por', 'Fecha de emisión (UTC)',
    ] : []),
  ]];
  for (const person of model.people) {
    for (const day of person.days) {
      rows.push([
        person.code, person.fullName, day.dateKey, person.timeZone, day.expected,
        day.cells.entry === '—' ? '' : day.cells.entry, day.cells.exit === '—' ? '' : day.cells.exit,
        day.cells.meal, day.workedMinutes, day.isOpen ? 'Sí' : '', day.lateMinutes, day.cells.status,
        day.pendingIncidents, day.justifiedIncidents, day.overtimeMinutes, day.overtimeReason,
        ...csvPunchGroups.flatMap(([group]) => csvPunchFields.map(([field]) =>
          (day.punchDetails?.[group] ?? []).flatMap((punch, index, punches) => {
            const value = field === 'original' && punch.manual ? 'Sin checada original' : punch[field];
            if (!value) return [];
            const label = [punch.label, punches.length > 1 ? index + 1 : null].filter(Boolean).join(' ');
            return [label ? `${label}: ${value}` : value];
          }))),
        day.ordinaryMinutes, day.ordinaryReview ? 'El tiempo extra registrado supera el tiempo trabajado' : '',
        ...(inspection ? [
          inspection.employerLegalName, inspection.employerRfc, inspection.employerRegistration,
          person.curp, person.jobCategory, inspection.issuedBy, inspection.issuedAt,
        ] : []),
      ]);
    }
  }
  const buffer = Buffer.from('\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
  return { filename, buffer };
}

export async function exportKioskPeriodReport(organizationId, period, db = prisma, now = new Date(), render = renderHtmlToPdfBuffer) {
  if (period.format === 'csv') return prepareKioskPeriodReport(organizationId, period, db, now);
  return withKioskPdfSlot(organizationId, async () => {
    const { filename, html } = await prepareKioskPeriodReport(organizationId, period, db, now);
    return { filename, buffer: await render(html, weeklyPunctualityPdfOptions()) };
  });
}

export async function exportKioskWeekPdf(organizationId, week, options, db = prisma, now = new Date(), render = renderHtmlToPdfBuffer) {
  return withKioskPdfSlot(organizationId, async () => {
    const { html, filename } = await prepareKioskWeekReport(organizationId, week, db, now, options);
    return { filename, buffer: await render(html, weeklyPunctualityPdfOptions()) };
  });
}
