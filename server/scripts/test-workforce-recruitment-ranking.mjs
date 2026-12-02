import assert from 'node:assert/strict';
import {
  getWorkforceRecruitmentRanking,
  setWorkforceRecruitmentRankingEnabled,
} from '../src/services/workforceRecruitmentRanking.service.js';

const organizationId = 'org-a';
const employees = ['ana', 'beto', 'carla', 'diego', 'elena'];
const now = new Date('2026-12-10T18:00:00Z');
const monthStart = new Date('2026-12-01T06:00:00Z');
const monthEnd = new Date('2027-01-01T06:00:00Z');
const previousMonth = new Date('2026-12-01T05:59:59Z');
const afterNow = new Date('2026-12-10T18:00:01Z');
const candidates = [
  { employee: 'ana', created: monthStart, approvals: [monthStart, now] },
  { employee: 'ana', created: now, approvals: [], hired: now },
  { employee: 'beto', created: previousMonth, approvals: [monthStart] },
  { employee: 'carla', created: previousMonth, approvals: [now] },
  { employee: 'diego', created: monthStart, approvals: [previousMonth, now] },
  { employee: 'diego', created: previousMonth, approvals: [], portalApproval: now },
  { employee: 'elena', created: afterNow, approvals: [afterNow] },
  { employee: 'ana', created: monthStart, approvals: [now], org: 'org-b' },
  { employee: 'inactive', created: monthStart, approvals: [now] },
];
const enabled = new Map([[organizationId, false], ['org-b', true]]);
let aggregateCalls = 0;
const db = {
  organization: {
    findUnique: async ({ where, select }) => {
      assert.deepEqual(select, { workforceRecruitmentRankingEnabled: true });
      return { workforceRecruitmentRankingEnabled: enabled.get(where.id) };
    },
    update: async ({ where, data }) => {
      enabled.set(where.id, data.workforceRecruitmentRankingEnabled);
      return data;
    },
  },
  workforceEmployee: {
    findMany: async ({ where, select }) => {
      assert.deepEqual(where, { organizationId, isActive: true });
      assert.deepEqual(select, { id: true });
      return employees.map((id) => ({ id }));
    },
  },
  recruitmentCandidate: {
    groupBy: async ({ by, where, _count }) => {
      aggregateCalls += 1;
      assert.deepEqual(by, ['registeredByWorkforceEmployeeId']);
      assert.deepEqual(_count, { _all: true });
      assert.equal(where.organizationId, organizationId);
      assert.deepEqual(where.registeredByWorkforceEmployeeId.in, employees);
      const inMonth = { gte: monthStart, lt: monthEnd, lte: now };
      const approvalFilter = (createdAt) => ({
        organizationId,
        stageEvents: {
          some: {
            organizationId,
            toStage: { organizationId, key: 'APPROVED' },
            changedByUserId: { not: null },
            createdAt,
          },
        },
      });
      const isApproval = Boolean(where.applications);
      if (isApproval) {
        assert.deepEqual(where.applications, {
          some: approvalFilter(inMonth),
          none: approvalFilter({ lt: monthStart }),
        });
      } else {
        assert.deepEqual(where.createdAt, inMonth);
      }
      const counted = candidates.filter(({ employee, created, approvals, org = organizationId }) =>
        org === where.organizationId && employees.includes(employee) &&
        (isApproval
          ? approvals.some((date) => date >= monthStart && date <= now) &&
            approvals.every((date) => date >= monthStart)
          : created >= monthStart && created <= now),
      );
      return employees.map((id) => ({
        registeredByWorkforceEmployeeId: id,
        _count: { _all: counted.filter((candidate) => candidate.employee === id).length },
      }));
    },
  },
};
const lookup = (id) => getWorkforceRecruitmentRanking({ id, organizationId }, {
  db,
  now,
  resolveTimeZone: async (orgId) => {
    assert.equal(orgId, organizationId);
    return 'America/Mexico_City';
  },
});

assert.equal(await lookup('ana'), null);
assert.equal(aggregateCalls, 0);
assert.equal(await setWorkforceRecruitmentRankingEnabled(organizationId, true, db), true);
assert.deepEqual(await lookup('ana'), {
  monthLabel: 'Diciembre de 2026',
  position: 1,
  total: 5,
  points: 5,
  registrations: 2,
  approvals: 1,
});
assert.equal((await lookup('beto')).position, 2);
assert.equal((await lookup('carla')).position, 2);
assert.equal((await lookup('diego')).position, 4);
assert.equal((await lookup('diego')).approvals, 0);
assert.equal((await lookup('elena')).points, 0);
assert.equal(await lookup('inactive'), null);
assert.equal(await setWorkforceRecruitmentRankingEnabled(organizationId, false, db), false);
assert.equal(await lookup('ana'), null);
assert.equal(enabled.get('org-b'), true);
console.log('OK: ranking mensual, empates, corte local, aprobados únicos, aislamiento y activación.');
