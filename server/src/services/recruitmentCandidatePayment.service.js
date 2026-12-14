import { z } from 'zod';
import { prisma } from '../db/client.js';

export const candidateInvoiceStatuses = ['PENDING', 'INVOICING', 'PAID', 'NOT_APPLICABLE'];
export const candidateTeamPaymentStatuses = ['PENDING', 'PAID', 'NOT_APPLICABLE'];

const amountSchema = z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/).nullable();
export const candidatePaymentWriteSchema = z.object({
  enabled: z.boolean(),
  invoiceStatus: z.enum(candidateInvoiceStatuses),
  teamStatus: z.enum(candidateTeamPaymentStatuses),
  invoiceAmount: amountSchema,
  teamAmount: amountSchema,
  revision: z.number().int().min(0).max(2147483646),
}).strict();

export function serializeCandidatePayments(row) {
  if (!row) return null;
  return {
    enabled: row.enabled,
    invoiceStatus: row.invoiceStatus,
    teamStatus: row.teamStatus,
    invoiceAmount: row.invoiceAmount?.toFixed(2) ?? null,
    teamAmount: row.teamAmount?.toFixed(2) ?? null,
    revision: row.revision,
  };
}

function paymentChangedError() {
  return Object.assign(new Error('Otra sesión actualizó los pagos. Cierra la ficha y vuelve a abrirla para cargar los cambios.'), {
    code: 'CANDIDATE_PAYMENT_CONFLICT',
  });
}

export async function updateCandidatePayments(organizationId, candidateId, changedBy, input, db = prisma) {
  const { revision, ...values } = candidatePaymentWriteSchema.parse(input);
  const where = { candidateId, candidate: { organizationId } };
  try {
    return await db.$transaction(async (tx) => {
      const candidate = await tx.recruitmentCandidate.findFirst({
        where: { id: candidateId, organizationId },
        select: { id: true, payments: true },
      });
      if (!candidate) {
        throw Object.assign(new Error('Candidato de reclutamiento no encontrado.'), { code: 'NOT_FOUND' });
      }

      const previous = serializeCandidatePayments(candidate.payments);
      if ((previous?.revision ?? 0) !== revision) throw paymentChangedError();
      if (!previous && !values.enabled) return null;
      const normalize = (amount) => {
        if (amount === null) return null;
        const [whole, fraction = ''] = amount.split('.');
        return `${Number(whole)}.${fraction.padEnd(2, '0')}`;
      };
      const snapshot = {
        ...values,
        invoiceAmount: normalize(values.invoiceAmount),
        teamAmount: normalize(values.teamAmount),
      };
      if (previous && Object.keys(snapshot).every((key) => previous[key] === snapshot[key])) return previous;

      const next = { ...snapshot, revision: revision + 1 };
      if (!previous) {
        await tx.recruitmentCandidatePayment.create({ data: { candidateId, ...next } });
      } else {
        const result = await tx.recruitmentCandidatePayment.updateMany({
          where: { ...where, revision },
          data: next,
        });
        if (result.count !== 1) throw paymentChangedError();
      }
      await tx.recruitmentCandidatePaymentEvent.create({
        data: { candidateId, revision: next.revision, snapshot, changedBy },
      });
      return next;
    });
  } catch (error) {
    if (error.code === 'P2002') throw paymentChangedError();
    throw error;
  }
}

export async function listCandidatePaymentHistory(organizationId, candidateId, before = null, db = prisma) {
  const pageSize = 10;
  const rows = await db.recruitmentCandidatePaymentEvent.findMany({
    where: {
      candidateId,
      payment: { candidate: { organizationId } },
      ...(before ? { revision: { lt: before } } : {}),
    },
    orderBy: { revision: 'desc' },
    take: pageSize + 1,
    select: { revision: true, snapshot: true, changedBy: true, createdAt: true },
  });
  const events = rows.slice(0, pageSize);
  return { events, nextBefore: rows.length > pageSize ? events.at(-1).revision : null };
}

export async function getCandidatePaymentStatusDates(organizationId, candidateId, db = prisma) {
  const events = db.recruitmentCandidatePaymentEvent;
  const scope = { candidateId, payment: { candidate: { organizationId } } };
  const latest = await events.findFirst({
    where: scope,
    orderBy: { revision: 'desc' },
    select: { revision: true, snapshot: true },
  });
  if (!latest) return null;

  async function currentStatus(statusKey) {
    const status = latest.snapshot[statusKey];
    const previous = await events.findFirst({
      where: {
        ...scope,
        revision: { lt: latest.revision },
        snapshot: { path: [statusKey], not: status },
      },
      orderBy: { revision: 'desc' },
      select: { revision: true },
    });
    // Look up the first event in the current run, independent of amount and toggle edits.
    const change = await events.findFirst({
      where: { ...scope, revision: { gt: previous?.revision ?? 0, lte: latest.revision } },
      orderBy: { revision: 'asc' },
      select: { createdAt: true },
    });
    return { status, changedAt: change?.createdAt ?? null };
  }

  const [invoice, team] = await Promise.all([currentStatus('invoiceStatus'), currentStatus('teamStatus')]);
  return { invoice, team };
}
