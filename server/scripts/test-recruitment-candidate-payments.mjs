import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import {
  getCandidatePaymentStatusDates,
  listCandidatePaymentHistory,
  updateCandidatePayments,
} from '../src/services/recruitmentCandidatePayment.service.js';

let current = null;
let competingEdit = false;
const events = [];
const relation = { candidate: { organizationId: 'org' } };
const db = {
  $transaction: async (callback) => callback({
    recruitmentCandidate: {
      findFirst: async ({ where }) => {
        assert.equal(where.id, 'candidate');
        if (where.organizationId !== 'org') return null;
        return { id: 'candidate', payments: current && {
          ...current,
          invoiceAmount: current.invoiceAmount === null ? null : new Prisma.Decimal(current.invoiceAmount),
          teamAmount: current.teamAmount === null ? null : new Prisma.Decimal(current.teamAmount),
        } };
      },
    },
    recruitmentCandidatePayment: {
      create: async ({ data }) => { current = data; },
      updateMany: async ({ where, data }) => {
        assert.deepEqual(where, { candidateId: 'candidate', ...relation, revision: current.revision });
        if (competingEdit) return { count: 0 };
        current = { ...current, ...data };
        return { count: 1 };
      },
    },
    recruitmentCandidatePaymentEvent: {
      create: async ({ data }) => {
        events.push({ ...data, createdAt: new Date(Date.UTC(2026, 11, data.revision)) });
      },
    },
  }),
  recruitmentCandidatePaymentEvent: {
    findFirst: async ({ where, orderBy, select }) => {
      assert.equal(where.candidateId, 'candidate');
      if (where.payment.candidate.organizationId !== 'org') return null;
      const rows = events.filter((event) => {
        const revision = where.revision;
        if (revision?.lt !== undefined && event.revision >= revision.lt) return false;
        if (revision?.gt !== undefined && event.revision <= revision.gt) return false;
        if (revision?.lte !== undefined && event.revision > revision.lte) return false;
        const snapshot = where.snapshot;
        return !snapshot || event.snapshot[snapshot.path[0]] !== snapshot.not;
      });
      const event = orderBy.revision === 'asc' ? rows[0] : rows.at(-1);
      return event ? Object.fromEntries(Object.keys(select).map((field) => [field, event[field]])) : null;
    },
    findMany: async ({ where, orderBy, take }) => {
      assert.deepEqual(where, { candidateId: 'candidate', payment: relation, revision: { lt: 3 } });
      assert.deepEqual(orderBy, { revision: 'desc' });
      assert.equal(take, 11);
      return events.filter((event) => event.revision < 3).toReversed();
    },
  },
};

const draft = {
  enabled: true,
  invoiceStatus: 'INVOICING',
  teamStatus: 'PENDING',
  invoiceAmount: '0001250.5',
  teamAmount: null,
  revision: 0,
};
const save = (input, org = 'org') => updateCandidatePayments(org, 'candidate', 'Admin', input, db);
assert.equal(await save({ ...draft, enabled: false }), null);
await assert.rejects(save(draft, 'other-org'), { code: 'NOT_FOUND' });
await assert.rejects(save({ ...draft, invoiceAmount: '-1.00' }), { name: 'ZodError' });
await assert.rejects(save({ ...draft, teamStatus: 'INVOICING' }), { name: 'ZodError' });

const first = await save(draft);
assert.equal(first.invoiceAmount, '1250.50');
assert.equal(await save({ ...draft, revision: 1 }).then((row) => row.revision), 1);
await assert.rejects(save({ ...draft, teamStatus: 'PAID' }), { code: 'CANDIDATE_PAYMENT_CONFLICT' });
competingEdit = true;
await assert.rejects(save({ ...draft, revision: 1, teamStatus: 'PAID' }), { code: 'CANDIDATE_PAYMENT_CONFLICT' });
competingEdit = false;

const disabled = await save({ ...first, enabled: false });
assert.equal(disabled.invoiceStatus, 'INVOICING');
assert.equal(disabled.invoiceAmount, '1250.50');
const reenabled = await save({ ...disabled, enabled: true, teamStatus: 'PAID' });
assert.equal(reenabled.revision, 3);
assert.deepEqual(events.map((event) => event.snapshot.teamStatus), ['PENDING', 'PENDING', 'PAID']);
assert.deepEqual(events.map((event) => event.changedBy), ['Admin', 'Admin', 'Admin']);
const history = await listCandidatePaymentHistory('org', 'candidate', 3, db);
assert.deepEqual(history.events.map((event) => event.revision), [2, 1]);
assert.equal(history.nextBefore, null);
assert.deepEqual(await getCandidatePaymentStatusDates('org', 'candidate', db), {
  invoice: { status: 'INVOICING', changedAt: events[0].createdAt },
  team: { status: 'PAID', changedAt: events[2].createdAt },
});
const withAmount = await save({ ...reenabled, invoiceAmount: '2000.00' });
assert.deepEqual(await getCandidatePaymentStatusDates('org', 'candidate', db), {
  invoice: { status: 'INVOICING', changedAt: events[0].createdAt },
  team: { status: 'PAID', changedAt: events[2].createdAt },
});
const pastStatus = await save({ ...withAmount, teamStatus: 'PENDING' });
assert.equal((await getCandidatePaymentStatusDates('org', 'candidate', db)).team.changedAt, events[4].createdAt);
await save({ ...pastStatus, invoiceStatus: 'PAID' });
assert.deepEqual(await getCandidatePaymentStatusDates('org', 'candidate', db), {
  invoice: { status: 'PAID', changedAt: events[5].createdAt },
  team: { status: 'PENDING', changedAt: events[4].createdAt },
});
assert.equal(await getCandidatePaymentStatusDates('other-org', 'candidate', db), null);
console.log('OK pagos de candidatos: validación, aislamiento, cambios concurrentes e independencia de fechas (base simulada).');
