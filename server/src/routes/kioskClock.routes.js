import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { assertEmpresaAdmin } from '../services/candidate.service.js';
import {
  activateKioskClock,
  createKioskEmployee,
  getKioskClock,
  getKioskDailyAttendance,
  getKioskPunchLocation,
  getKioskPunchMapUrl,
  getPublicKioskContext,
  identifyKioskEmployee,
  listKioskShifts,
  recordKioskPunch,
  saveKioskShift,
  updateKioskEmployee,
  updateKioskEmployeeSchedule,
  updateKioskEmployeeShiftPlan,
  updateKioskEmployerIdentity,
  updateKioskIncidentReasons,
  updateKioskPayrollCalendar,
} from '../services/kioskClock.service.js';
import { exportKioskPeriodReport, exportKioskWeekPdf } from '../services/kioskClockReport.service.js';
import { deleteKioskPunchPhoto, getKioskPunchPhoto, KIOSK_PUNCH_PHOTO_MAX_BYTES } from '../services/kioskPunchPhoto.service.js';
import { saveKioskAttendanceAdjustment } from '../services/kioskAttendanceAdjustment.service.js';
import { listKioskAttendanceClarifications, resolveKioskAttendanceClarification, setKioskEmployeePortalAccess } from '../services/kioskEmployeePortal.service.js';
import { changeKioskAttendancePeriod, getClosedKioskAttendancePeriod, reviewKioskAttendancePeriod } from '../services/kioskAttendancePeriod.service.js';
import {
  KIOSK_INCIDENT_REASONS_LIMIT, KIOSK_INCIDENT_REASON_MAX_LENGTH, KIOSK_INCIDENTS, KIOSK_OVERTIME_MAX_MINUTES, KIOSK_PUNCH_TYPES,
} from '../utils/kioskAttendance.util.js';

const employeeCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/).transform((code) => code.toUpperCase());
const employeeIdentity = z.object({
  code: employeeCode,
  fullName: z.string().trim().min(2).max(160),
  curp: z.string().trim().toUpperCase().regex(/^[A-Z]{4}\d{6}[A-Z]{6}[A-Z0-9]\d$/, 'Escribe una CURP de 18 caracteres.').nullable().optional(),
  jobCategory: z.string().trim().min(1).max(120).nullable().optional(),
}).strict();
const employerIdentity = z.object({
  employerLegalName: z.string().trim().min(2).max(160).nullable(),
  employerRfc: z.string().trim().toUpperCase().regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/, 'Escribe un RFC de 12 o 13 caracteres.').nullable(),
  employerRegistration: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,32}$/, 'Usa letras, números o guiones para el registro patronal.').nullable(),
}).strict();
const shiftHours = z.object({
  start: z.string().length(5),
  end: z.string().length(5),
}).strict();
const workSchedule = shiftHours.extend({
  toleranceMinutes: z.number().int(),
  weekdays: z.array(z.number().int()).max(7),
  weekendHours: z.object({ '6': shiftHours.optional(), '7': shiftHours.optional() }).strict().optional(),
}).strict();
const shiftId = z.string().min(1).max(64);
const shiftPlan = z.object({
  shiftId: shiftId.nullable(),
  changes: z.array(z.object({ date: z.string().date(), shiftId: shiftId.nullable() }).strict()).max(24),
  restDates: z.array(z.string().date()).max(366).optional(),
}).strict();
const shiftTemplate = z.object({ name: z.string().trim().min(2).max(60), workSchedule }).strict();
const kioskLink = z.object({
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
});
const credentials = kioskLink.extend({
  punchKey: z.string().regex(/^[0-9]{6}$/),
});
const punch = credentials.extend({
  type: z.enum(KIOSK_PUNCH_TYPES),
  revision: z.number().int().min(0).max(2_147_483_646),
  requestId: z.string().uuid().transform((id) => id.toLowerCase()),
  photo: z.string().min(1).max(Math.ceil(KIOSK_PUNCH_PHOTO_MAX_BYTES / 3) * 4).optional(),
  withoutPhoto: z.literal(true).optional(),
  location: z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracyMeters: z.number().finite().nonnegative(),
  }).strict().optional(),
  withoutLocation: z.literal(true).optional(),
}).strict().refine(({ photo, withoutPhoto, location, withoutLocation }) =>
  (!photo || !withoutPhoto) && (!location || !withoutLocation),
);
const employeeChange = z.union([
  employeeIdentity,
  z.object({ isActive: z.boolean() }).strict(),
  z.object({ renewKey: z.literal(true) }).strict(),
  z.object({ requiresPunchPhoto: z.boolean() }).strict(),
  z.object({ requiresPunchLocation: z.boolean() }).strict(),
]);
const adjustmentBase = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  requestId: z.string().uuid().transform((id) => id.toLowerCase()),
  reason: z.string().trim().min(3).max(KIOSK_INCIDENT_REASON_MAX_LENGTH),
  note: z.string().trim().max(500).optional(),
});
const punchTime = {
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  nextDay: z.boolean(),
};
const exportEmployeeIds = z.preprocess(
  value => typeof value === 'string' ? [value] : value,
  z.array(z.string().trim().min(1).max(64)).nonempty().optional(),
);
const exportOptions = z.object({
  format: z.enum(['csv', 'pdf']),
  includePhotos: z.enum(['0', '1']).optional(),
  inspection: z.literal('1').optional(),
  employeeIds: exportEmployeeIds,
});
const civilDate = z.string().length(10);
const attendancePeriodRange = z.object({
  from: z.string().date(),
  to: z.string().date(),
}).strict();
const attendancePeriodChange = z.discriminatedUnion('action', [
  attendancePeriodRange.extend({ action: z.literal('close'), acceptIncidents: z.boolean() }),
  attendancePeriodRange.extend({ action: z.literal('reopen'), closedAt: z.string().datetime(), reason: z.string().trim().min(3).max(500) }),
]);
const exportPeriod = z.discriminatedUnion('mode', [
  exportOptions.extend({ mode: z.literal('week'), date: civilDate }).strict(),
  exportOptions.extend({ mode: z.literal('payroll'), date: civilDate }).strict(),
  exportOptions.extend({ mode: z.literal('range'), from: civilDate, to: civilDate }).strict(),
]);
const adjustment = z.discriminatedUnion('action', [
  adjustmentBase.extend({
    action: z.literal('SET_OVERTIME'),
    overtimeMinutes: z.number().int().min(0).max(KIOSK_OVERTIME_MAX_MINUTES),
    overtimeRevision: z.number().int().nonnegative(),
  }).strict(),
  adjustmentBase.extend({ action: z.literal('JUSTIFY'), incident: z.enum(KIOSK_INCIDENTS) }).strict(),
  adjustmentBase.extend({
    action: z.literal('EDIT_PUNCH'), ordinal: z.number().int().positive(),
    previousAt: z.string().datetime(), ...punchTime,
  }).strict(),
  adjustmentBase.extend({
    action: z.literal('ADD_PUNCH'),
    events: z.union([
      z.tuple([z.object({ type: z.enum(KIOSK_PUNCH_TYPES), ...punchTime }).strict()]),
      z.tuple([
        z.object({ type: z.literal('CHECK_IN'), ...punchTime }).strict(),
        z.object({ type: z.literal('CHECK_OUT'), ...punchTime }).strict(),
      ]),
    ]),
  }).strict(),
]);

export const kioskClockOrgRoutes = Router();
export const kioskClockPublicRoutes = Router();

kioskClockOrgRoutes.use(async (req, res, next) => {
  try {
    const admin = await assertEmpresaAdmin(req.session.userId);
    req.kioskAdmin = admin;
    req.kioskOrganizationId = admin.organizationId;
    res.set('Cache-Control', 'no-store');
    next();
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/', async (req, res, next) => {
  try {
    res.json({ clock: await getKioskClock(req.kioskOrganizationId) });
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/daily', async (req, res, next) => {
  try {
    const { date } = z.object({ date: z.string().length(10).optional() }).parse(req.query);
    const attendance = await getKioskDailyAttendance(req.kioskOrganizationId, date);
    const closedPeriod = attendance.date < attendance.today
      ? await getClosedKioskAttendancePeriod(req.kioskOrganizationId, attendance.date)
      : null;
    res.json({ ...attendance, closedPeriod });
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/punches/:id/photo', async (req, res, next) => {
  try {
    const id = z.string().min(1).max(64).parse(req.params.id);
    const photo = await getKioskPunchPhoto(req.kioskOrganizationId, id);
    if (!photo) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'La foto ya no está disponible.' });
      return;
    }
    res.set('Cross-Origin-Resource-Policy', 'same-origin').type('image/jpeg').send(Buffer.from(photo.jpeg));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/punches/:id/location', async (req, res, next) => {
  try {
    const id = z.string().min(1).max(64).parse(req.params.id);
    res.json({ location: await getKioskPunchLocation(req.kioskOrganizationId, id) });
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/punches/:id/location/map', async (req, res, next) => {
  try {
    const id = z.string().min(1).max(64).parse(req.params.id);
    const url = await getKioskPunchMapUrl(req.kioskOrganizationId, id);
    res.set('Referrer-Policy', 'no-referrer').redirect(url);
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.delete('/punches/:id/photo', async (req, res, next) => {
  try {
    const id = z.string().min(1).max(64).parse(req.params.id);
    if (!(await deleteKioskPunchPhoto(req.kioskOrganizationId, id))) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'La foto ya no está disponible.' });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/weekly/export', async (req, res, next) => {
  try {
    const { week, includePhotos, employeeIds } = z.object({
      week: z.string().length(10),
      includePhotos: z.enum(['0', '1']).optional(),
      employeeIds: exportEmployeeIds,
    }).parse(req.query);
    const { buffer, filename } = await exportKioskWeekPdf(req.kioskOrganizationId, week, { includePhotos: includePhotos === '1', employeeIds });
    res.type('pdf').attachment(filename).send(buffer);
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/attendance/export', async (req, res, next) => {
  try {
    const period = exportPeriod.parse(req.query);
    const { buffer, filename } = await exportKioskPeriodReport(req.kioskOrganizationId, {
      ...period,
      includePhotos: period.includePhotos === '1',
      inspection: period.inspection === '1',
      issuedBy: req.kioskAdmin.fullName || req.kioskAdmin.email,
    });
    res.attachment(filename).type(period.format === 'csv' ? 'text/csv; charset=utf-8' : 'pdf').send(buffer);
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/attendance/period', async (req, res, next) => {
  try {
    res.json(await reviewKioskAttendancePeriod(req.kioskOrganizationId, attendancePeriodRange.parse(req.query)));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.post('/attendance/period', async (req, res, next) => {
  try {
    res.json(await changeKioskAttendancePeriod(req.kioskAdmin, attendancePeriodChange.parse(req.body)));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.patch('/payroll-calendar', async (req, res, next) => {
  try {
    const { payrollWeekEnd } = z.object({ payrollWeekEnd: z.number().int().min(1).max(7).nullable() })
      .strict().parse(req.body);
    res.json(await updateKioskPayrollCalendar(req.kioskOrganizationId, payrollWeekEnd));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.patch('/incident-reasons', async (req, res, next) => {
  try {
    const labels = z.array(z.string().min(3).max(KIOSK_INCIDENT_REASON_MAX_LENGTH)).max(KIOSK_INCIDENT_REASONS_LIMIT);
    const { previous, reasons } = z.object({ previous: labels, reasons: labels }).strict().parse(req.body);
    res.json(await updateKioskIncidentReasons(req.kioskOrganizationId, previous, reasons));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.post('/activate', async (req, res, next) => {
  try {
    res.json({ clock: await activateKioskClock(req.kioskOrganizationId) });
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.patch('/inspection/employer', async (req, res, next) => {
  try {
    res.json(await updateKioskEmployerIdentity(req.kioskOrganizationId, employerIdentity.parse(req.body)));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.post('/employees', async (req, res, next) => {
  try {
    const employee = employeeIdentity.extend({
      requiresPunchPhoto: z.boolean().optional(),
      requiresPunchLocation: z.boolean().optional(),
    }).strict();
    const body = z.union([
      employee.extend({ workSchedule }),
      employee.extend({ shiftPlan: shiftPlan.extend({ shiftId }) }),
    ]).parse(req.body);
    res.status(201).json(await createKioskEmployee(req.kioskOrganizationId, body));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.patch('/employees/:id', async (req, res, next) => {
  try {
    const body = employeeChange.parse(req.body);
    res.json(await updateKioskEmployee(req.kioskOrganizationId, req.params.id, body));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.patch('/employees/:id/portal-access', async (req, res, next) => {
  try {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    res.json(await setKioskEmployeePortalAccess(req.kioskOrganizationId, req.params.id, enabled));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/clarifications', async (req, res, next) => {
  try {
    const query = z.object({ status: z.enum(['pending', 'resolved']).default('pending'), page: z.coerce.number().int().min(1).max(1000).default(1) }).strict().parse(req.query);
    res.json(await listKioskAttendanceClarifications(req.kioskOrganizationId, { resolved: query.status === 'resolved', page: query.page }));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.post('/clarifications/:id/resolve', async (req, res, next) => {
  try {
    const { resolution } = z.object({ resolution: z.string().trim().min(2).max(500) }).strict().parse(req.body);
    res.json(await resolveKioskAttendanceClarification(req.kioskAdmin, req.params.id, resolution));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.patch('/employees/:id/schedule', async (req, res, next) => {
  try {
    const body = z.union([workSchedule, z.object({ shiftPlan }).strict()]).parse(req.body);
    res.json(await (body.shiftPlan
      ? updateKioskEmployeeShiftPlan(req.kioskOrganizationId, req.params.id, body.shiftPlan)
      : updateKioskEmployeeSchedule(req.kioskOrganizationId, req.params.id, body)));
  } catch (error) {
    next(error);
  }
});

kioskClockOrgRoutes.get('/shifts', async (req, res, next) => {
  try {
    res.json({ shifts: await listKioskShifts(req.kioskOrganizationId) });
  } catch (error) { next(error); }
});

kioskClockOrgRoutes.post('/shifts', async (req, res, next) => {
  try {
    const { name, workSchedule } = shiftTemplate.parse(req.body);
    res.status(201).json(await saveKioskShift(req.kioskOrganizationId, name, workSchedule));
  } catch (error) { next(error); }
});

kioskClockOrgRoutes.patch('/shifts/:id', async (req, res, next) => {
  try {
    const { name, workSchedule } = shiftTemplate.parse(req.body);
    res.json(await saveKioskShift(req.kioskOrganizationId, name, workSchedule, req.params.id));
  } catch (error) { next(error); }
});

kioskClockOrgRoutes.post('/employees/:id/attendance-adjustments', async (req, res, next) => {
  try {
    res.json(await saveKioskAttendanceAdjustment(req.kioskAdmin, req.params.id, adjustment.parse(req.body)));
  } catch (error) {
    next(error);
  }
});

const limitMessage = { error: 'RATE_LIMIT', message: 'Demasiados intentos. Espera unos minutos.' };
kioskClockPublicRoutes.use(rateLimit({
  windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false, message: limitMessage,
}));
kioskClockPublicRoutes.post('/contexto', async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await getPublicKioskContext(kioskLink.strict().parse(req.body)));
  } catch (error) {
    next(error);
  }
});

const failedAttemptOptions = {
  windowMs: 5 * 60_000,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  message: limitMessage,
};
const failedIpLimiter = rateLimit({ ...failedAttemptOptions, max: 12 });
const failedClockLimiter = rateLimit({
  ...failedAttemptOptions,
  max: 30,
  keyGenerator: (req) => req.kioskInput.publicKey,
});

function kioskPublicPost(path, schema, operation) {
  kioskClockPublicRoutes.post(path, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    req.kioskInput = schema.parse(req.body);
    next();
  }, failedIpLimiter, failedClockLimiter, async (req, res, next) => {
    try {
      res.json(await operation(req.kioskInput));
    } catch (error) {
      next(error);
    }
  });
}

kioskPublicPost('/identificar', credentials, identifyKioskEmployee);
kioskPublicPost('/marcar', punch, recordKioskPunch);
