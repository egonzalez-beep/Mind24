import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { regenerateTimeclockSession, requireTimeclockMutationOrigin } from '../middleware/timeclockSession.middleware.js';
import {
  activateEmployeePortal, authenticateEmployeePortal, getKioskEmployeeHistory,
  loadEmployeePortalAccount, requestKioskAttendanceClarification,
} from '../services/kioskEmployeePortal.service.js';

export const kioskEmployeePortalCookie = {
  name: 'mind24.kiosk.employee.sid', httpOnly: true, sameSite: 'strict',
  path: '/api/mis-checadas', maxAge: 8 * 60 * 60 * 1000,
};

const router = Router();
const dateString = z.string().date().refine(date => date >= '1900-01-01');
const requestLimit = rateLimit({
  windowMs: 15 * 60_000, max: 45, standardHeaders: true, legacyHeaders: false,
  message: { error: 'RATE_LIMIT', message: 'Espera unos minutos antes de volver a intentarlo.' },
});
const accountLimit = rateLimit({
  windowMs: 15 * 60_000, max: 10, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => req.employeePortalInput.userNumber,
  message: { error: 'RATE_LIMIT', message: 'Hubo varios intentos para este usuario. Intenta nuevamente en unos minutos.' },
});
const userNumber = z.string().regex(/^\d{9}$/);
const passwordLength = value => Buffer.byteLength(value, 'utf8') <= 72;
const loginInput = z.object({ userNumber, password: z.string().min(1).max(72).refine(passwordLength) }).strict();
const activationInput = z.object({
  userNumber, activationCode: z.string().regex(/^\d{8}$/), password: z.string().min(8).max(72).refine(passwordLength),
}).strict();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

function registerEmployeeAccess(path, schema, authenticate) {
  router.post(path, requireTimeclockMutationOrigin, requestLimit, (req, _res, next) => {
    req.employeePortalInput = schema.parse(req.body);
    next();
  }, accountLimit, async (req, res, next) => {
    try {
      const access = await authenticate(req.employeePortalInput);
      await regenerateTimeclockSession(req);
      req.session.employeePortal = access;
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });
}

registerEmployeeAccess('/login', loginInput, ({ userNumber: number, password }) => authenticateEmployeePortal(number, password));
registerEmployeeAccess('/activate', activationInput, ({ userNumber: number, activationCode, password }) => activateEmployeePortal(number, activationCode, password));

router.use(async (req, res, next) => {
  try {
    const access = req.session?.employeePortal;
    const account = access ? await loadEmployeePortalAccount(access) : null;
    if (!account) {
      if (access) req.session.destroy(() => {});
      return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Entra desde Soy empleado con tu número de usuario y contraseña.' });
    }
    req.employeePortalAccount = account;
    next();
  } catch (error) {
    next(error);
  }
});

router.get('/dashboard', (req, res) => {
  const { kioskEmployee, fullName, organization } = req.employeePortalAccount;
  res.json({ name: kioskEmployee?.fullName ?? fullName, organizationName: organization.name, hasAttendance: Boolean(kioskEmployee) });
});

function requireAttendance(req, res, next) {
  const employee = req.employeePortalAccount.kioskEmployee;
  if (!employee) return res.status(403).json({ error: 'FORBIDDEN', message: 'Tu empresa todavía no ha vinculado tus checadas.' });
  req.kioskEmployee = employee;
  next();
}

router.get('/history', requireAttendance, async (req, res, next) => {
  try {
    const { end } = z.object({ end: dateString.optional() }).strict().parse(req.query);
    res.json(await getKioskEmployeeHistory(req.kioskEmployee, end));
  } catch (error) {
    next(error);
  }
});

router.post('/clarifications', requireTimeclockMutationOrigin, requireAttendance, requestLimit, async (req, res, next) => {
  try {
    const input = z.object({
      date: dateString, punchId: z.string().min(1).max(64).optional(),
      requestId: z.string().uuid().transform(id => id.toLowerCase()), message: z.string().trim().min(2).max(500),
    }).strict().parse(req.body);
    res.status(201).json(await requestKioskAttendanceClarification(req.kioskEmployee, input));
  } catch (error) {
    next(error);
  }
});

router.post('/logout', requireTimeclockMutationOrigin, (req, res, next) => {
  req.session.destroy(error => {
    if (error) return next(error);
    res.clearCookie(kioskEmployeePortalCookie.name, { path: kioskEmployeePortalCookie.path, sameSite: kioskEmployeePortalCookie.sameSite });
    res.json({ ok: true });
  });
});

export default router;
