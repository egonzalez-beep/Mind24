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

function buildReportDay(window, attendance, otherPunches, justified, overtime, context) {
  const { timeZone, punchTime, now, includePhotos } = context;
  const { dateKey, end } = window;
  const owned = attendance.punches;
  const last = owned.at(-1);
  const { workedMs, coveredMs } = measuredTime(owned, attendance);
  const { status, label } = dayStatus(attendance, owned, now, justified);
  const entry = [];
  const exit = [];
  const meal = [];
  const punches = [...owned, ...otherPunches].sort(kioskComparePunches);
  for (const { type, recordedAt, originalRecordedAt, isManual } of punches) {
    const annotation = (isManual ? ' (manual)' : '') + (originalRecordedAt ? ' (corregida)' : '');
    const time = punchTime.format(recordedAt) + (recordedAt >= end ? ' (+1 día)' : '') + annotation;
    switch (type) {
      case 'CHECK_IN': entry.push(time); break;
      case 'MEAL_IN': meal.push('Regreso ' + time); break;
      case 'MEAL_OUT': meal.push('Salida ' + time); break;
      case 'CHECK_OUT': exit.push(time); break;
    }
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
  const photos = includePhotos ? punches.flatMap((punch) => {
    if (punch.photoStatus !== 'CAPTURED' || !punch.photo?.jpeg?.length) return [];
    const capturedAt = punch.originalRecordedAt ?? punch.recordedAt;
    const time = punchTime.format(capturedAt);
    const date = localDateKey(capturedAt, timeZone);
    const captureLabel = date === dateKey ? time
      : date === addDaysToDateKey(dateKey, 1) ? time + ' (+1 día)'
      : date + ' · ' + time;
    return [{
      label: punchLabels[punch.type] + ' · ' + captureLabel,
      jpegBase64: Buffer.from(punch.photo.jpeg).toString('base64'),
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
    ...(includePhotos && { photos }),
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
  for (const adjustment of employee.attendanceAdjustments ?? []) {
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
    return [buildReportDay(window, attendance, otherPunches, justified, overtime, context)];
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
    ...(context.includePhotos && { includePhotos: true }),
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
    if (+new Date(to) - +new Date(from) >= 366 * 86_400_000) {
      throw invalidPeriod('Elige un periodo de hasta 366 días.');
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

function mergeClosedReportPhotos(snapshot, people = []) {
  const evidence = new Map(people.map(({ employeeId, days }) =>
    [employeeId, new Map(days.map(day => [day.dateKey, day.photos]))]));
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
      includePhotos: Boolean(person.employeeId),
      days: person.days.map(day => ({
        ...day,
        photos: person.employeeId ? evidence.get(person.employeeId)?.get(day.dateKey) ?? [] : [],
      })),
    })),
  };
}

export async function kioskAttendanceReportModel(organizationId, period, db, now, includePhotos = false, useClosed = true) {
  const clock = await db.kioskClock.findUnique({
    where: { organizationId },
    select: { id: true, timeZone: true, payrollWeekEnd: true, organization: { select: { name: true } } },
  });
  if (!clock) {
    throw Object.assign(new Error('Activa primero el reloj checador.'), { code: 'NOT_FOUND' });
  }
  const { timeZone } = clock;
  const { from, to, week } = resolveReportPeriod(period, clock, now);
  const closed = useClosed && await db.kioskAttendancePeriod.findFirst({
    where: { clockId: clock.id, from: new Date(from), to: new Date(to), closedAt: { not: null } },
    select: { snapshot: true },
  });
  if (closed && !includePhotos) return closed.snapshot;
  const closedEmployeeIds = closed ? closed.snapshot.people.map(person => person.employeeId).filter(Boolean) : null;
  if (closedEmployeeIds?.length === 0) return mergeClosedReportPhotos(closed.snapshot);
  const dayCount = (+new Date(to) - +new Date(from)) / 86_400_000 + 1;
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
      ...(closedEmployeeIds && { id: { in: closedEmployeeIds } }),
    },
    orderBy: [{ fullName: 'asc' }, { code: 'asc' }],
    select: {
      id: true, fullName: true, code: true, isActive: true, createdAt: true, restDates: true,
      schedules: { where: { effectiveOn: { lte: new Date(addDaysToDateKey(lastDate, 1)) } }, orderBy: { effectiveOn: 'desc' } },
      punches: {
        where: { recordedAt: { gte: windows[0].start, lt: followingEnd, lte: now } },
        orderBy: kioskPunchOrder,
        select: includePhotos
          ? { ...kioskAttendancePunchFields, photoStatus: true, photo: { select: { jpeg: true } } }
          : kioskAttendancePunchFields,
      },
      attendanceAdjustments: {
        where: { action: { in: ['JUSTIFY', 'SET_OVERTIME'] }, date: { gte: new Date(from), lte: new Date(lastDate) }, createdAt: { lte: now } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { date: true, action: true, incident: true, reason: true, isCatalogReason: true, overtimeMinutes: true, overtimeRevision: true },
      },
    },
  });
  const punchTime = new Intl.DateTimeFormat('es-MX', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const context = { timeZone, punchTime, now, includePhotos, atMinute: kioskMinuteLookup(timeZone) };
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
  return closed ? mergeClosedReportPhotos(closed.snapshot, people) : model;
}

export async function prepareKioskWeekReport(organizationId, week, db = prisma, now = new Date(), { includePhotos = false } = {}) {
  const model = await kioskAttendanceReportModel(organizationId, { mode: 'week', date: week }, db, now, includePhotos);
  return { ...model, html: buildWeeklyPunctualityReportDocument(model), filename: `mind24-checadas-${model.from}.pdf` };
}

function csvCell(value) {
  const raw = Array.isArray(value) ? value.join(' | ') : String(value ?? '');
  const text = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(raw) ? "'" + raw : raw;
  return '"' + text.replaceAll('"', '""') + '"';
}

export async function prepareKioskPeriodReport(organizationId, period, db = prisma, now = new Date()) {
  const { format, includePhotos = false } = period;
  const model = await kioskAttendanceReportModel(organizationId, period, db, now, format === 'pdf' && includePhotos);
  const filename = `mind24-checadas-${model.from}-${model.to}.${format}`;
  if (format === 'pdf') {
    const html = buildWeeklyPunctualityReportDocument({
      ...model,
      title: 'Reporte de asistencia y puntualidad',
      weekLabel: model.rangeLabel,
      emptyLabel: 'No hay colaboradores para este periodo.',
    });
    return { filename, html };
  }
  const rows = [[
    'Número de empleado', 'Colaborador', 'Fecha de jornada', 'Zona horaria', 'Turno previsto',
    'Entradas', 'Salidas', 'Comida', 'Minutos trabajados', 'Tiempo parcial', 'Minutos de retardo', 'Estado',
    'Incidencias pendientes', 'Incidencias justificadas', 'Minutos de tiempo extra', 'Etiqueta de tiempo extra',
  ]];
  for (const person of model.people) {
    for (const day of person.days) {
      rows.push([
        person.code, person.fullName, day.dateKey, person.timeZone, day.expected,
        day.cells.entry === '—' ? '' : day.cells.entry, day.cells.exit === '—' ? '' : day.cells.exit,
        day.cells.meal, day.workedMinutes, day.isOpen ? 'Sí' : '', day.lateMinutes, day.cells.status,
        day.pendingIncidents, day.justifiedIncidents, day.overtimeMinutes, day.overtimeReason,
      ]);
    }
  }
  const buffer = Buffer.from('\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
  return { filename, buffer };
}

export async function exportKioskPeriodReport(organizationId, period) {
  const { filename, buffer, html } = await prepareKioskPeriodReport(organizationId, period);
  return { filename, buffer: buffer ?? await renderHtmlToPdfBuffer(html, weeklyPunctualityPdfOptions()) };
}

export async function exportKioskWeekPdf(organizationId, week, options) {
  const { html, filename } = await prepareKioskWeekReport(organizationId, week, prisma, new Date(), options);
  const buffer = await renderHtmlToPdfBuffer(html, weeklyPunctualityPdfOptions());
  return { buffer, filename };
}
