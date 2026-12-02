import { prisma } from '../db/client.js';
import { resolveOrganizationIanaTimezone } from './organizationTimezone.service.js';
import {
  currentMonthYmInTimeZone,
  monthBoundsInTimeZone,
  monthLabelEs,
} from './workforceGoalMetrics.service.js';

export async function getWorkforceRecruitmentRankingEnabled(organizationId, db = prisma) {
  const organization = await db.organization.findUnique({
    where: { id: organizationId },
    select: { workforceRecruitmentRankingEnabled: true },
  });
  return organization?.workforceRecruitmentRankingEnabled === true;
}

export async function setWorkforceRecruitmentRankingEnabled(organizationId, enabled, db = prisma) {
  const organization = await db.organization.update({
    where: { id: organizationId },
    data: { workforceRecruitmentRankingEnabled: enabled },
    select: { workforceRecruitmentRankingEnabled: true },
  });
  return organization.workforceRecruitmentRankingEnabled;
}

export async function getWorkforceRecruitmentRanking(
  { id: employeeId, organizationId },
  { db = prisma, now = new Date(), resolveTimeZone = resolveOrganizationIanaTimezone } = {},
) {
  if (!(await getWorkforceRecruitmentRankingEnabled(organizationId, db))) return null;

  const [employees, timeZone] = await Promise.all([
    db.workforceEmployee.findMany({
      where: { organizationId, isActive: true },
      select: { id: true },
    }),
    resolveTimeZone(organizationId),
  ]);
  const employeeIds = employees.map(({ id }) => id);
  if (!employeeIds.includes(employeeId)) return null;

  const month = currentMonthYmInTimeZone(now, timeZone);
  const { start, endExclusive } = monthBoundsInTimeZone(month, timeZone);
  const inMonth = { gte: start, lt: endExclusive, lte: now };
  const candidateWhere = {
    organizationId,
    registeredByWorkforceEmployeeId: { in: employeeIds },
  };
  const approvalFilter = (createdAt) => ({
    organizationId,
    stageEvents: {
      some: {
        organizationId,
        toStage: { organizationId, key: 'APPROVED' },
        // Portal registrations can select APPROVED without an administrator approving them.
        changedByUserId: { not: null },
        createdAt,
      },
    },
  });

  // Group candidate rows so each candidate earns approval points once, across all vacancies.
  const [registrations, approvals] = await Promise.all([
    db.recruitmentCandidate.groupBy({
      by: ['registeredByWorkforceEmployeeId'],
      where: { ...candidateWhere, createdAt: inMonth },
      _count: { _all: true },
    }),
    db.recruitmentCandidate.groupBy({
      by: ['registeredByWorkforceEmployeeId'],
      where: {
        ...candidateWhere,
        applications: {
          some: approvalFilter(inMonth),
          none: approvalFilter({ lt: start }),
        },
      },
      _count: { _all: true },
    }),
  ]);
  const countsByEmployee = (rows) =>
    new Map(rows.map((row) => [row.registeredByWorkforceEmployeeId, row._count._all]));
  const registrationCounts = countsByEmployee(registrations);
  const approvalCounts = countsByEmployee(approvals);
  const scoreFor = (id) => (registrationCounts.get(id) ?? 0) + 3 * (approvalCounts.get(id) ?? 0);
  const points = scoreFor(employeeId);

  // Tied employees share a position: 1, 2, 2, 4.
  return {
    monthLabel: monthLabelEs(month, timeZone),
    position: 1 + employeeIds.filter((id) => scoreFor(id) > points).length,
    total: employeeIds.length,
    points,
    registrations: registrationCounts.get(employeeId) ?? 0,
    approvals: approvalCounts.get(employeeId) ?? 0,
  };
}
