import assert from 'node:assert/strict';
import {
  getRecruitmentInterviewAgenda,
  listRecruitmentInterviewAgendaPending,
  listRecruitmentInterviewAgendaPendingHires,
} from '../src/services/recruitmentInterviewAgenda.service.js';

const org = 'org-demo';
const zone = 'America/Tijuana';
const now = new Date('2026-12-01T02:00:00Z');
const appointed = new Date('2026-11-30T18:30:00Z');
const noHour = new Date('2026-11-30T08:00:00Z');
const makeApp = (id, overrides = {}) => ({
  id, appliedAt: new Date('2026-11-01T18:00:00Z'), stageId: 'client',
  stage: { id: 'client', key: 'CLIENT_INTERVIEW', name: 'Entrevista con cliente' },
  candidate: { id: 'candidate-' + id, fullName: 'Persona prueba', archivedAt: null },
  vacancy: { title: 'Almacenista', clientName: 'Planta de prueba' },
  interviewScheduledAt: null,
  ...overrides,
});
const regular = makeApp('regular', { interviewScheduledAt: appointed });
const legacy = makeApp('legacy', { interviewScheduledAt: noHour, interviewTimeSpecified: false });
const closed = makeApp('closed', { closureOutcome: 'DECLINED' });
const parked = makeApp('parked', { stage: { id: 'park', key: 'INTERVIEW_NO_SHOW', name: 'No asistió' } });
const approved = makeApp('approved', {
  stage: { id: 'approved', key: 'APPROVED', name: 'Aprobado' },
  scheduledEmploymentStartDate: new Date('2026-11-30T00:00:00Z'),
});
const overdue = makeApp('overdue', { scheduledEmploymentStartDate: new Date('2026-11-29T00:00:00Z') });
const futureHire = makeApp('future', { scheduledEmploymentStartDate: new Date('2026-12-02T00:00:00Z') });
const hireFixtures = [overdue, approved, futureHire];
let requestedMonth = '2026-11';
const makeEvent = (id, application, eventType, scheduledAt = appointed) => ({
  id, application, applicationId: application.id, eventType, scheduledAt, createdAt: now,
  stage: application.stage, stageId: application.stageId,
});

const calendarDb = {
  recruitmentApplicationInterviewEvent: {
    async findMany({ where }) {
      assert.equal(where.organizationId, org);
      assert.equal(where.application.candidate.organizationId, org);
      assert.equal(where.application.vacancy.organizationId, org);
      assert(!where.eventType.in.includes('RESCHEDULED'));
      if (requestedMonth === '2026-12') {
        assert.equal(where.scheduledAt.gte.toISOString(), '2026-12-01T08:00:00.000Z');
        return [];
      }
      assert.equal(where.scheduledAt.gte.toISOString(), '2026-11-01T07:00:00.000Z');
      assert.equal(where.scheduledAt.lt.toISOString(), '2026-12-01T08:00:00.000Z');
      return [
        makeEvent('scheduled-1', regular, 'SCHEDULED'),
        makeEvent('scheduled-2', regular, 'SCHEDULED', new Date('2026-12-01T00:00:00Z')),
        makeEvent('attended', closed, 'ATTENDED'),
        makeEvent('no-show', parked, 'NO_SHOW'),
        makeEvent('approved-history', approved, 'ATTENDED'),
        makeEvent('cancelled', closed, 'CANCELLED'),
        makeEvent('old-closed-schedule', closed, 'SCHEDULED'),
      ];
    },
  },
  recruitmentApplication: {
    async findMany({ where }) {
      assert.equal(where.organizationId, org);
      const range = where.scheduledEmploymentStartDate;
      if (range) {
        assert.deepEqual(where.candidate, { organizationId: org, archivedAt: null });
        assert.deepEqual(where.vacancy, { organizationId: org });
        assert.deepEqual(where.stage, { key: 'APPROVED', isActive: true });
        assert.equal(where.closureOutcome, null);
        assert.equal(where.employmentStartDate, null);
        assert.equal(range.gte.toISOString(), requestedMonth + '-01T00:00:00.000Z');
        assert.equal(range.lt.toISOString(), requestedMonth === '2026-11' ? '2026-12-01T00:00:00.000Z' : '2027-01-01T00:00:00.000Z');
        return hireFixtures.filter((app) => app.scheduledEmploymentStartDate >= range.gte && app.scheduledEmploymentStartDate < range.lt);
      }
      assert(where.interviewScheduledAt);
      return requestedMonth === '2026-11' ? [regular, legacy] : [];
    },
  },
  $transaction: (queries) => Promise.all(queries),
};
const data = await getRecruitmentInterviewAgenda({
  organizationId: org, now, db: calendarDb, resolveTimeZone: async () => zone,
});
assert.equal(data.today, '2026-11-30');
assert.equal(data.month, '2026-11');
assert.equal(data.timeZone, zone);
assert(data.entries.every((row) => row.date === '2026-11-30'));
assert.equal(data.entries.filter((row) => row.interview.eventType === 'SCHEDULED').length, 3);
assert.equal(data.entries.filter((row) => row.applicationId === 'legacy')[0].interview.scheduledTimeSpecified, false);
assert.equal(data.entries.find((row) => row.interview.id === 'attended').readonly, true);
assert(!data.entries.some((row) => row.interview.id === 'old-closed-schedule'));
assert(data.entries.some((row) => row.applicationId === parked.id && row.interview.id === 'no-show'));
assert(data.entries.some((row) => row.applicationId === approved.id && row.interview.id === 'approved-history'));
assert(data.entries.some((row) => row.interview.id === 'cancelled'));
assert.deepEqual(data.pendingHires.map((row) => row.scheduledDate), ['2026-11-29', '2026-11-30']);

requestedMonth = '2026-12';
const nextMonth = await getRecruitmentInterviewAgenda({
  organizationId: org, month: requestedMonth, now, db: calendarDb, resolveTimeZone: async () => zone,
});
assert.equal(nextMonth.today, '2026-11-30');
assert.equal(nextMonth.month, requestedMonth);
assert.deepEqual(nextMonth.entries, []);
assert.deepEqual(nextMonth.pendingHires.map((row) => [row.applicationId, row.scheduledDate]), [['future', '2026-12-02']]);

const pages = Array.from({ length: 31 }, (_, i) => makeApp(String(i + 1).padStart(2, '0')));
const unassigned = [
  { id: '00', fullName: 'Sin vacante al inicio', createdAt: pages[0].appliedAt },
  { id: '29', fullName: 'Sin vacante en segunda página', createdAt: pages[0].appliedAt },
];
const pendingDb = {
  recruitmentApplication: {
    async findMany({ where, orderBy, take }) {
      assert.equal(where.organizationId, org);
      assert.equal(where.candidate.archivedAt, null);
      assert.deepEqual(where.vacancy, { organizationId: org, status: 'ACTIVE' });
      assert.equal(where.closureOutcome, null);
      assert.deepEqual(new Set(where.stage.key.in), new Set(['INITIAL_INTERVIEW', 'CLIENT_INTERVIEW']));
      assert.equal(where.interviewScheduledAt, null);
      assert.deepEqual(where.interviewEvents.none, { organizationId: org, eventType: 'SCHEDULED' });
      assert.deepEqual(orderBy, [{ appliedAt: 'asc' }, { id: 'asc' }]);
      assert.equal(take, 31);
      if (!where.OR) return pages;
      assert.equal(where.OR[1].id.gt, '29');
      assert.equal(where.OR[1].appliedAt.toISOString(), pages[28].appliedAt.toISOString());
      return pages.slice(29);
    },
  },
  recruitmentCandidate: {
    async findMany({ where, orderBy, take }) {
      assert.equal(where.organizationId, org);
      assert.equal(where.archivedAt, null);
      assert.deepEqual(where.applications, { none: {} });
      assert.deepEqual(orderBy, [{ createdAt: 'asc' }, { id: 'asc' }]);
      assert.equal(take, 31);
      if (!where.OR) return unassigned;
      assert.equal(where.OR[1].id.gte, '29');
      assert.equal(where.OR[1].createdAt.toISOString(), unassigned[1].createdAt.toISOString());
      return [unassigned[1]];
    },
  },
  $transaction: (queries) => Promise.all(queries),
};
const firstPage = await listRecruitmentInterviewAgendaPending({ organizationId: org, db: pendingDb });
assert.equal(firstPage.entries.length, 30);
assert.equal(firstPage.entries[0].candidateId, '00');
assert.equal(firstPage.entries[0].applicationId, null);
assert.equal(firstPage.entries.at(-1).applicationId, '29');
const nextPage = await listRecruitmentInterviewAgendaPending({
  organizationId: org, cursor: firstPage.nextCursor, db: pendingDb,
});
assert.deepEqual(nextPage.entries.map((row) => row.applicationId ?? row.candidateId), ['29', '30', '31']);
assert.equal(nextPage.entries[0].applicationId, null);
assert.equal(nextPage.nextCursor, null);
await assert.rejects(listRecruitmentInterviewAgendaPending({
  organizationId: org, cursor: 'invalid', db: pendingDb,
}), { code: 'VALIDATION_ERROR' });

const hireDb = {
  recruitmentApplication: {
    async findMany({ where, orderBy }) {
      assert.equal(where.organizationId, org);
      assert.deepEqual(where.candidate, { organizationId: org, archivedAt: null });
      assert.deepEqual(where.vacancy, { organizationId: org });
      assert.deepEqual(where.stage, { key: 'APPROVED', isActive: true });
      assert.equal(where.closureOutcome, null);
      assert.equal(where.employmentStartDate, null);
      assert.deepEqual(orderBy, [{ scheduledEmploymentStartDate: 'asc' }, { id: 'asc' }]);
      assert.equal(where.scheduledEmploymentStartDate.lte.toISOString(), '2026-11-30T00:00:00.000Z');
      return [overdue, approved];
    },
  },
};
const hires = await listRecruitmentInterviewAgendaPendingHires({
  organizationId: org, now, db: hireDb, resolveTimeZone: async () => zone,
});
assert.equal(hires.today, '2026-11-30');
assert.deepEqual(hires.entries.map((row) => [row.applicationId, row.scheduledDate]), [
  ['overdue', '2026-11-29'],
  ['approved', '2026-11-30'],
]);
assert.deepEqual(hires.entries[1], {
  applicationId: 'approved',
  candidateId: 'candidate-approved',
  candidateName: 'Persona prueba',
  vacancyTitle: 'Almacenista',
  scheduledDate: '2026-11-30',
});
console.log('Agenda de entrevistas: zona horaria, citas, resultados, paginación e ingresos pendientes OK.');
