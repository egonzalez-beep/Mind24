import { prisma } from '../db/client.js';
import {
  candidateInvoiceStatuses,
  candidateTeamPaymentStatuses,
  serializeCandidatePayments,
} from './recruitmentCandidatePayment.service.js';
import {
  assertCandidateCanBeArchived,
  classifyRecruitmentApplication,
  lockRecruitmentCandidateForProcessChange,
  recruitmentTerminalOutcomeAt,
} from './recruitmentProcessClosure.service.js';
import {
  comparableRecruitmentContactPhone,
  maskRecruitmentContactEmail,
  maskRecruitmentContactPhone,
  normalizeRecruitmentCandidateCurp,
  normalizeRecruitmentCandidateFullName,
  prepareRecruitmentCandidateWritePayload,
  recruitmentCandidateCurpForLookup,
  resolveRecruitmentCandidatePhoneFields,
  resolveRecruitmentCandidateProfileFields,
  resolveRecruitmentCandidateProfileSecondary,
  resolveRecruitmentCandidateSourceFields,
  RECRUITMENT_CANDIDATE_PROFILE_OPTIONS,
  RECRUITMENT_CANDIDATE_SOURCE_OPTIONS,
} from './recruitmentCandidateCatalog.service.js';

export {
  comparableRecruitmentContactPhone,
  maskRecruitmentContactEmail,
  maskRecruitmentContactPhone,
  normalizeRecruitmentCandidateFullName,
} from './recruitmentCandidateCatalog.service.js';
export { normalizeRecruitmentCandidatePhoneDigits } from './recruitmentCandidateCatalog.service.js';

function serializeResumeMetadata(row) {
  if (!row) return null;
  return {
    id: row.id,
    candidateId: row.candidateId,
    originalFileName: row.originalFileName,
    mimeType: row.mimeType,
    fileSize: row.fileSize,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Candidato sin WorkforceEmployee de registro. No es un id de otra tabla. */
export const CANDIDATE_DIRECTORY_UNASSIGNED_RECRUITER = '__none__';
const CANDIDATE_DIRECTORY_FILTER_LIMIT = 40;

export const RECRUITMENT_CANDIDATE_LIST_DEFAULT_LIMIT = 25;
export const RECRUITMENT_CANDIDATE_LIST_MAX_LIMIT = 50;
export const WORKFORCE_REGISTERED_CANDIDATES_DEFAULT_LIMIT = 15;
export const WORKFORCE_REGISTERED_CANDIDATES_MAX_LIMIT = 50;

function trimOrNull(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

export function normalizeRecruitmentCandidateEmail(email) {
  const v = trimOrNull(email);
  return v ? v.toLowerCase() : null;
}

export function emptyRecruitmentCandidateApplicationSummary() {
  return { total: 0, active: 0, hired: 0, rejected: 0, declined: 0 };
}

export function serializeRegisteredByWorkforceEmployee(emp) {
  if (!emp) return null;
  return {
    id: emp.id,
    fullName: emp.fullName,
    hasProfilePhoto: !!emp.profilePhotoPath,
  };
}

const registeredByInclude = {
  registeredByWorkforceEmployee: {
    select: { id: true, fullName: true, profilePhotoPath: true },
  },
};

export function serializeRecruitmentCandidate(row, extras = {}) {
  const registeredBy =
    extras.registeredBy !== undefined
      ? extras.registeredBy
      : row.registeredByWorkforceEmployee !== undefined
        ? serializeRegisteredByWorkforceEmployee(row.registeredByWorkforceEmployee)
        : undefined;
  return {
    id: row.id,
    fullName: row.fullName,
    profile: row.profile,
    profileOther: row.profileOther,
    profileSecondary: row.profileSecondary,
    phone: row.phone,
    whatsapp: row.whatsapp,
    email: row.email,
    curp: row.curp ? String(row.curp).replace(/\s+/g, '').toUpperCase() : null,
    city: row.city,
    state: row.state,
    locality: row.locality,
    neighborhood: row.neighborhood,
    source: row.source,
    sourceOther: row.sourceOther,
    notes: row.notes,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(extras.applicationSummary != null ? { applicationSummary: extras.applicationSummary } : {}),
    ...(extras.primaryActiveProcess !== undefined
      ? { primaryActiveProcess: extras.primaryActiveProcess }
      : {}),
    ...(extras.tags != null ? { tags: extras.tags } : {}),
    ...(extras.tagExtraCount != null ? { tagExtraCount: extras.tagExtraCount } : {}),
    ...(extras.assignedTags != null ? { assignedTags: extras.assignedTags } : {}),
    ...(registeredBy !== undefined ? { registeredBy } : {}),
  };
}

function serializeEmploymentStartDateValue(v) {
  if (v == null) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function serializeCandidateApplicationEmploymentExit(row) {
  const exit = row?.employmentExit;
  if (!exit) return null;
  return {
    id: exit.id,
    exitDate: serializeEmploymentStartDateValue(exit.exitDate),
    reason: exit.reason || '',
    underWarranty: exit.underWarranty === true,
    registeredByUserId: exit.registeredByUserId || null,
    registeredAt: exit.createdAt ? exit.createdAt.toISOString() : null,
  };
}

function serializeCandidateApplicationProcess(row) {
  const employmentStartDate = serializeEmploymentStartDateValue(row.employmentStartDate);
  const historyHiredAt = row.stage.key === 'EMPLOYMENT_EXIT'
    ? row.stageEvents?.findLast((event) => event.toStage?.key === 'HIRED')?.createdAt
    : null;
  return {
    applicationId: row.id,
    appliedAt: row.appliedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    notes: row.notes,
    interviewScheduledAt: row.interviewScheduledAt
      ? row.interviewScheduledAt.toISOString()
      : null,
    interviewTimeSpecified: row.interviewTimeSpecified !== false,
    hiredStageEnteredAt: row.hiredStageEnteredAt ? row.hiredStageEnteredAt.toISOString() : null,
    ...(historyHiredAt ? { historyHiredAt: historyHiredAt.toISOString() } : {}),
    employmentStartDate,
    scheduledEmploymentStartDate: serializeEmploymentStartDateValue(row.scheduledEmploymentStartDate),
    employmentExit: serializeCandidateApplicationEmploymentExit(row),
    vacancy: {
      id: row.vacancy.id,
      title: row.vacancy.title,
      clientName: row.vacancy.clientName,
      status: row.vacancy.status,
    },
    stage: {
      id: row.stage.id,
      key: row.stage.key,
      name: row.stage.name,
    },
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    terminalOutcomeAt: (() => {
      const at = recruitmentTerminalOutcomeAt(row);
      return at ? at.toISOString() : null;
    })(),
    closureOutcome: row.closureOutcome || null,
    closureReason: row.closureReason || null,
    closureNote: row.closureNote || null,
    blocksReapplication: row.blocksReapplication !== false,
  };
}

export async function assertRecruitmentCandidateInOrg(candidateId, organizationId, db = prisma) {
  const row = await db.recruitmentCandidate.findFirst({
    where: { id: candidateId, organizationId },
  });
  if (!row) {
    const err = new Error('NOT_FOUND');
    err.code = 'NOT_FOUND';
    err.message = 'Candidato de reclutamiento no encontrado.';
    throw err;
  }
  return row;
}

export async function buildApplicationSummariesByCandidateId(organizationId, candidateIds) {
  const map = new Map(candidateIds.map((id) => [id, emptyRecruitmentCandidateApplicationSummary()]));
  if (!candidateIds.length) return map;

  const rows = await prisma.recruitmentApplication.findMany({
    where: { organizationId, candidateId: { in: candidateIds } },
    select: { candidateId: true, closureOutcome: true, stage: { select: { key: true } } },
  });

  for (const row of rows) {
    const summary = map.get(row.candidateId) ?? emptyRecruitmentCandidateApplicationSummary();
    summary.total += 1;
    const kind = classifyRecruitmentApplication(row.stage?.key, row.closureOutcome);
    if (kind === 'declined') summary.declined += 1;
    else if (kind === 'hired') summary.hired += 1;
    else if (kind === 'rejected') summary.rejected += 1;
    else summary.active += 1;
    map.set(row.candidateId, summary);
  }
  return map;
}

/** Proceso activo principal por candidato (etapa + vacante) para listado cartera. */
export async function buildPrimaryActivePreviewByCandidateId(
  organizationId,
  candidateIds,
  preferredVacancyId = null,
) {
  const map = new Map(candidateIds.map((id) => [id, null]));
  if (!candidateIds.length) return map;

  const rows = await prisma.recruitmentApplication.findMany({
    where: {
      organizationId,
      candidateId: { in: candidateIds },
      closureOutcome: null,
      // Preview «activo» = cola operativa; INTERVIEW_NO_SHOW queda solo en su columna.
      stage: { key: { notIn: ['HIRED', 'EMPLOYMENT_EXIT', 'REJECTED', 'INTERVIEW_NO_SHOW'] } },
    },
    include: {
      vacancy: { select: { id: true, title: true } },
      stage: { select: { id: true, key: true, name: true } },
    },
    orderBy: [{ updatedAt: 'desc' }, { appliedAt: 'desc' }],
  });

  const byCandidate = new Map();
  for (const row of rows) {
    if (!byCandidate.has(row.candidateId)) byCandidate.set(row.candidateId, []);
    byCandidate.get(row.candidateId).push(row);
  }

  for (const [candidateId, apps] of byCandidate) {
    let pick = apps[0];
    if (preferredVacancyId) {
      const ctx = apps.find((a) => a.vacancy?.id === preferredVacancyId);
      if (ctx) pick = ctx;
    }
    map.set(candidateId, {
      listPreviewKind: 'active',
      stageName: pick.stage?.name || pick.stage?.key || 'Etapa',
      stageKey: pick.stage?.key || null,
      vacancyTitle: pick.vacancy?.title || '—',
      vacancyId: pick.vacancy?.id || null,
      applicationId: pick.id,
      interviewScheduledAt: pick.interviewScheduledAt
        ? pick.interviewScheduledAt.toISOString()
        : null,
      interviewTimeSpecified: pick.interviewTimeSpecified !== false,
    });
  }
  return map;
}

/**
 * Orden del proceso terminal cuando no hay closedAt.
 * closedAt es el instante de cierre. Un histórico sin ese campo usa updatedAt,
 * el último cambio persistido, y solo después appliedAt. No rellena la base.
 */
export function recruitmentTerminalRecencyMs(row) {
  const stamp = row?.closedAt || row?.updatedAt || row?.appliedAt || null;
  const ms = stamp ? new Date(stamp).getTime() : 0;
  return Number.isFinite(ms) ? ms : 0;
}

function previewFromTerminalRow(row, kind) {
  const stageName =
    kind === 'declined'
      ? 'Declinó'
      : kind === 'hired'
        ? 'Contratado'
        : kind === 'exited'
          ? 'Baja'
          : 'Rechazado';
  const listPreviewKind =
    kind === 'declined'
      ? 'declined'
      : kind === 'hired'
        ? 'hired'
        : kind === 'exited'
          ? 'exited'
          : 'rejected';
  return {
    listPreviewKind,
    stageName,
    stageKey: row.stage?.key || null,
    vacancyTitle: row.vacancy?.title || '—',
    vacancyId: row.vacancy?.id || null,
    closureReason: kind === 'declined' ? row.closureReason || null : null,
    closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null,
  };
}

/**
 * Un candidato, un resultado. Abierto gana fuera de esta función.
 * Si hay contratación vigente, gana. Si no, Baja; luego declinación/rechazo.
 */
export function pickCandidateTerminalListPreview(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const hired = list.filter(
    (row) => classifyRecruitmentApplication(row.stage?.key, row.closureOutcome) === 'hired',
  );
  const exited = list.filter(
    (row) => classifyRecruitmentApplication(row.stage?.key, row.closureOutcome) === 'exited',
  );
  const pool = hired.length
    ? hired
    : exited.length
      ? exited
      : list.filter((row) => {
          const kind = classifyRecruitmentApplication(row.stage?.key, row.closureOutcome);
          return kind === 'declined' || kind === 'rejected';
        });
  if (!pool.length) return null;
  const pick = pool.slice().sort((a, b) => recruitmentTerminalRecencyMs(b) - recruitmentTerminalRecencyMs(a))[0];
  const kind = classifyRecruitmentApplication(pick.stage?.key, pick.closureOutcome);
  return previewFromTerminalRow(pick, kind);
}

/** Resultado terminal por candidato para listado de cartera y Espacio de trabajo. */
export async function buildLatestTerminalPreviewByCandidateId(organizationId, candidateIds) {
  const map = new Map(candidateIds.map((id) => [id, null]));
  if (!candidateIds.length) return map;

  const rows = await prisma.recruitmentApplication.findMany({
    where: {
      organizationId,
      candidateId: { in: candidateIds },
      OR: [
        { closureOutcome: { not: null } },
        { stage: { key: { in: ['HIRED', 'EMPLOYMENT_EXIT', 'REJECTED'] } } },
      ],
    },
    include: {
      vacancy: { select: { id: true, title: true } },
      stage: { select: { id: true, key: true, name: true } },
    },
    orderBy: [{ updatedAt: 'desc' }, { appliedAt: 'desc' }],
  });

  const byCandidate = new Map();
  for (const row of rows) {
    if (!byCandidate.has(row.candidateId)) byCandidate.set(row.candidateId, []);
    byCandidate.get(row.candidateId).push(row);
  }
  for (const [candidateId, apps] of byCandidate) {
    map.set(candidateId, pickCandidateTerminalListPreview(apps));
  }
  return map;
}

/** Prioridad: proceso activo → terminal más reciente → null (sin preview). */
export function resolveCandidateListProcessPreview(activePreview, terminalPreview) {
  if (activePreview) return activePreview;
  if (terminalPreview) return terminalPreview;
  return null;
}

function directoryFilterError(message) {
  const err = new Error('VALIDATION_ERROR');
  err.code = 'VALIDATION_ERROR';
  err.message = message;
  return err;
}

function directoryValueList(value) {
  if (value == null || value === '') return [];
  const raw = Array.isArray(value) ? value : [value];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const text = trimOrNull(item);
    if (!text || seen.has(text)) continue;
    if (text.length > 80) throw directoryFilterError('Filtro no válido.');
    seen.add(text);
    out.push(text);
  }
  return out;
}

function canonicalCatalogValue(value, options, message) {
  const hit = options.find((option) => option.toLowerCase() === value.toLowerCase());
  if (!hit) throw directoryFilterError(message);
  return hit;
}

/**
 * El directorio lo abre un User empresa_admin. El registro del candidato
 * apunta solo a WorkforceEmployee y no hay relación User ↔ colaborador,
 * así que «Registrados por mí» no tiene una resolución inequívoca.
 */
export function normalizeCandidateDirectoryFilters(options = {}) {
  const profiles = directoryValueList([].concat(options.profiles || [], options.profile || []));
  const sources = directoryValueList([].concat(options.sources || [], options.source || []));
  const tagIds = directoryValueList([].concat(options.tagIds || [], options.tagId || []));
  const stageIds = directoryValueList([].concat(options.stageIds || [], options.stageId || []));
  const recruiterIds = directoryValueList(options.recruiterIds);
  const vacancyIds = directoryValueList(options.vacancyIds);
  const invoiceStatuses = directoryValueList(options.invoiceStatuses);
  const teamPaymentStatuses = directoryValueList(options.teamPaymentStatuses);
  if (invoiceStatuses.some((status) => !candidateInvoiceStatuses.includes(status))
    || teamPaymentStatuses.some((status) => !candidateTeamPaymentStatuses.includes(status))) {
    throw directoryFilterError('Estado de pago no válido.');
  }
  const groups = [profiles, sources, tagIds, stageIds, recruiterIds, vacancyIds];
  if (groups.some((group) => group.length > CANDIDATE_DIRECTORY_FILTER_LIMIT)) {
    throw directoryFilterError('Selecciona menos filtros a la vez.');
  }
  const unique = (values) => [...new Set(values)];
  return {
    profiles: unique(profiles.map((value) => canonicalCatalogValue(
      value,
      RECRUITMENT_CANDIDATE_PROFILE_OPTIONS,
      'Perfil no válido.',
    ))),
    sources: unique(sources.map((value) => canonicalCatalogValue(
      value,
      RECRUITMENT_CANDIDATE_SOURCE_OPTIONS,
      'Fuente no válida.',
    ))),
    tagIds,
    stageIds,
    recruiterIds,
    vacancyIds,
    ...(invoiceStatuses.length ? { invoiceStatuses } : {}),
    ...(teamPaymentStatuses.length ? { teamPaymentStatuses } : {}),
  };
}

async function assertIdsInOrg(model, organizationId, ids, message) {
  if (!ids.length) return;
  const rows = await prisma[model].findMany({
    where: { organizationId, id: { in: ids } },
    select: { id: true },
  });
  if (rows.length !== ids.length) throw directoryFilterError(message);
}

export async function assertCandidateDirectoryFilterIds(organizationId, filters) {
  const recruiterIds = filters.recruiterIds.filter(
    (id) => id !== CANDIDATE_DIRECTORY_UNASSIGNED_RECRUITER,
  );
  await Promise.all([
    assertIdsInOrg('recruitmentStage', organizationId, filters.stageIds, 'Etapa no válida para esta organización.'),
    assertIdsInOrg('recruitmentCandidateTag', organizationId, filters.tagIds, 'Etiqueta no válida para esta organización.'),
    assertIdsInOrg('recruitmentVacancy', organizationId, filters.vacancyIds, 'Vacante no válida para esta organización.'),
    assertIdsInOrg('workforceEmployee', organizationId, recruiterIds, 'Reclutador no válido para esta organización.'),
  ]);
}

const VACANCY_STATUS_ORDER = { ACTIVE: 0, PAUSED: 1, COVERED: 2, CLOSED: 3 };

export async function listCandidateDirectoryFilterOptions(organizationId) {
  const [recruiters, unassignedCount, vacancies] = await Promise.all([
    prisma.workforceEmployee.findMany({
      where: {
        organizationId,
        recruitmentCandidatesRegistered: { some: { organizationId } },
      },
      select: { id: true, fullName: true, isActive: true },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    }),
    prisma.recruitmentCandidate.count({
      where: { organizationId, registeredByWorkforceEmployeeId: null },
    }),
    prisma.recruitmentVacancy.findMany({
      where: { organizationId, applications: { some: { organizationId } } },
      select: { id: true, title: true, status: true },
    }),
  ]);
  vacancies.sort((a, b) => {
    const byStatus = (VACANCY_STATUS_ORDER[a.status] ?? 9) - (VACANCY_STATUS_ORDER[b.status] ?? 9);
    if (byStatus) return byStatus;
    return String(a.title).localeCompare(String(b.title), 'es');
  });
  return {
    registeredByMeAvailable: false,
    hasUnassignedRecruiter: unassignedCount > 0,
    recruiters,
    vacancies,
  };
}

/** Columnas mínimas para match fuerte + serialización enmascarada (sin apps/notas/docs). */
const DUPLICATE_MATCH_SELECT = {
  id: true,
  fullName: true,
  profile: true,
  phone: true,
  whatsapp: true,
  email: true,
  curp: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  registeredByWorkforceEmployee: { select: { fullName: true } },
};

/** Payload seguro para preflight / 409 (sin CURP completa ni contactos en claro). */
export function serializeRecruitmentDuplicateMatch(row, processPreview = null) {
  const contactRaw = row.whatsapp || row.phone || null;
  return {
    id: row.id,
    fullName: row.fullName,
    profile: row.profile,
    phoneMasked: maskRecruitmentContactPhone(contactRaw),
    emailMasked: maskRecruitmentContactEmail(row.email),
    archived: !!row.archivedAt,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt || null,
    registeredByName: row.registeredByWorkforceEmployee?.fullName || null,
    primaryProcess: processPreview
      ? {
          vacancyTitle: processPreview.vacancyTitle || null,
          stageName: processPreview.stageName || null,
          stageKey: processPreview.stageKey || null,
          listPreviewKind: processPreview.listPreviewKind || null,
        }
      : null,
  };
}

function candidateRowMatchesPhoneKey(row, phoneKey) {
  if (!phoneKey) return false;
  return (
    comparableRecruitmentContactPhone(row.phone) === phoneKey ||
    comparableRecruitmentContactPhone(row.whatsapp) === phoneKey
  );
}

/**
 * Coincidencias fuertes: correo, CURP o teléfono/WhatsApp comparable (10 dígitos MX).
 * Compara teléfono en memoria dentro de la organización (sin columna normalizada).
 * Incluye archivados. Deduplica por id. No cruza organizaciones.
 */
export async function findPotentialDuplicateRecruitmentCandidates(
  organizationId,
  { email, phone, whatsapp, curp } = {},
  { excludeCandidateId, db = prisma, skipProcessPreview = false } = {},
) {
  const normEmail = normalizeRecruitmentCandidateEmail(email);
  const phoneKey =
    comparableRecruitmentContactPhone(phone) || comparableRecruitmentContactPhone(whatsapp);
  const normCurp = recruitmentCandidateCurpForLookup(curp);
  const exclude = excludeCandidateId ? { id: { not: excludeCandidateId } } : {};

  if (!normEmail && !phoneKey && !normCurp) {
    const empty = [];
    empty.curpConflict = false;
    return empty;
  }

  const byId = new Map();
  let curpConflict = false;

  if (normEmail) {
    const emailRows = await db.recruitmentCandidate.findMany({
      where: {
        organizationId,
        ...exclude,
        email: { equals: normEmail, mode: 'insensitive' },
      },
      select: DUPLICATE_MATCH_SELECT,
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    for (const row of emailRows) byId.set(row.id, row);
  }

  if (normCurp) {
    const curpRows = await db.recruitmentCandidate.findMany({
      where: {
        organizationId,
        ...exclude,
        curp: { equals: normCurp, mode: 'insensitive' },
      },
      select: DUPLICATE_MATCH_SELECT,
      orderBy: { updatedAt: 'desc' },
      take: 20,
    });
    curpConflict = curpRows.length > 0;
    for (const row of curpRows) byId.set(row.id, row);
  }

  if (phoneKey) {
    // phone es NOT NULL: se leen contactos de la org y se filtra por clave de 10 dígitos.
    const phoneRows = await db.recruitmentCandidate.findMany({
      where: { organizationId, ...exclude },
      select: DUPLICATE_MATCH_SELECT,
      orderBy: { updatedAt: 'desc' },
    });
    for (const row of phoneRows) {
      if (candidateRowMatchesPhoneKey(row, phoneKey)) byId.set(row.id, row);
    }
  }

  const merged = [...byId.values()].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const limited = merged.slice(0, 10);
  let activeMap = new Map();
  let terminalMap = new Map();
  if (!skipProcessPreview && limited.length) {
    const ids = limited.map((r) => r.id);
    [activeMap, terminalMap] = await Promise.all([
      buildPrimaryActivePreviewByCandidateId(organizationId, ids),
      buildLatestTerminalPreviewByCandidateId(organizationId, ids),
    ]);
  }
  const list = limited.map((row) =>
    serializeRecruitmentDuplicateMatch(
      row,
      resolveCandidateListProcessPreview(activeMap.get(row.id), terminalMap.get(row.id)),
    ),
  );
  list.curpConflict = curpConflict;
  return list;
}

export function assertNoStrongRecruitmentDuplicates(matches, { curpConflict = false } = {}) {
  if (!matches?.length && !curpConflict) return;
  const err = new Error('Encontramos un candidato que podría ser la misma persona.');
  err.code = 'CANDIDATE_DUPLICATE';
  err.matches = Array.isArray(matches) ? matches : [];
  err.curpConflict = curpConflict === true;
  throw err;
}

function encodeListCursor(createdAt, id) {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url');
}

function decodeListCursor(cursor) {
  try {
    const raw = Buffer.from(String(cursor), 'base64url').toString('utf8');
    const sep = raw.lastIndexOf('|');
    if (sep <= 0) return null;
    const createdAt = new Date(raw.slice(0, sep));
    const id = raw.slice(sep + 1);
    if (Number.isNaN(createdAt.getTime()) || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

export function buildCandidateListWhere(organizationId, options) {
  const {
    includeArchived = false,
    archivedOnly = false,
    q,
    cursor,
  } = options;
  const filters = options.directoryFilters || normalizeCandidateDirectoryFilters(options);

  const and = [{ organizationId }];
  if (archivedOnly === true) {
    and.push({ archivedAt: { not: null } });
  } else if (!includeArchived) {
    and.push({ archivedAt: null });
  }

  const qTrim = trimOrNull(q);
  if (qTrim && qTrim.length > 120) throw directoryFilterError('La búsqueda es demasiado larga.');
  if (qTrim) {
    and.push({
      OR: [
        { fullName: { contains: qTrim, mode: 'insensitive' } },
        { profile: { contains: qTrim, mode: 'insensitive' } },
        { phone: { contains: qTrim, mode: 'insensitive' } },
        { whatsapp: { contains: qTrim, mode: 'insensitive' } },
        { email: { contains: qTrim, mode: 'insensitive' } },
        { city: { contains: qTrim, mode: 'insensitive' } },
        { state: { contains: qTrim, mode: 'insensitive' } },
      ],
    });
  }

  if (filters.profiles.length) {
    and.push({
      OR: filters.profiles.map((profile) => ({ profile: { equals: profile, mode: 'insensitive' } })),
    });
  }

  if (filters.sources.length) {
    and.push({
      OR: filters.sources.map((source) => ({ source: { equals: source, mode: 'insensitive' } })),
    });
  }

  if (filters.tagIds.length) {
    and.push({
      tagAssignments: {
        some: { organizationId, tagId: { in: filters.tagIds } },
      },
    });
  }

  if (filters.stageIds.length) {
    and.push({
      applications: {
        some: { organizationId, stageId: { in: filters.stageIds } },
      },
    });
  }

  if (filters.invoiceStatuses?.length || filters.teamPaymentStatuses?.length) {
    and.push({
      payments: {
        is: {
          enabled: true,
          ...(filters.invoiceStatuses?.length ? { invoiceStatus: { in: filters.invoiceStatuses } } : {}),
          ...(filters.teamPaymentStatuses?.length ? { teamStatus: { in: filters.teamPaymentStatuses } } : {}),
        },
      },
    });
  }

  if (filters.vacancyIds.length) {
    and.push({
      applications: {
        some: { organizationId, vacancyId: { in: filters.vacancyIds } },
      },
    });
  }

  if (filters.recruiterIds.length) {
    const ids = filters.recruiterIds.filter((id) => id !== CANDIDATE_DIRECTORY_UNASSIGNED_RECRUITER);
    const includeUnassigned = filters.recruiterIds.includes(CANDIDATE_DIRECTORY_UNASSIGNED_RECRUITER);
    const or = [];
    if (ids.length) or.push({ registeredByWorkforceEmployeeId: { in: ids } });
    if (includeUnassigned) or.push({ registeredByWorkforceEmployeeId: null });
    if (or.length === 1) and.push(or[0]);
    else if (or.length > 1) and.push({ OR: or });
  }

  const decoded = cursor ? decodeListCursor(cursor) : null;
  if (cursor && !decoded) {
    const err = new Error('VALIDATION_ERROR');
    err.code = 'VALIDATION_ERROR';
    err.message = 'Cursor de paginación inválido.';
    throw err;
  }
  if (decoded) {
    and.push({
      OR: [
        { createdAt: { lt: decoded.createdAt } },
        { createdAt: decoded.createdAt, id: { lt: decoded.id } },
      ],
    });
  }

  return { AND: and };
}

export function buildWorkforceRegisteredCandidatesWhere(organizationId, workforceEmployeeId, options = {}) {
  const { previewFilter, cursor } = options;
  const and = [
    { organizationId },
    { registeredByWorkforceEmployeeId: workforceEmployeeId },
    { archivedAt: null },
  ];

  if (previewFilter === 'in_process') {
    and.push({
      applications: {
        some: {
          organizationId,
          closureOutcome: null,
          // Cartera de inasistencia: fuera de «En proceso» / cola activa.
          stage: { key: { notIn: ['HIRED', 'EMPLOYMENT_EXIT', 'REJECTED', 'INTERVIEW_NO_SHOW'] } },
        },
      },
    });
  }

  const decoded = cursor ? decodeListCursor(cursor) : null;
  if (cursor && !decoded) {
    const err = new Error('VALIDATION_ERROR');
    err.code = 'VALIDATION_ERROR';
    err.message = 'Cursor de paginación inválido.';
    throw err;
  }
  if (decoded) {
    and.push({
      OR: [
        { createdAt: { lt: decoded.createdAt } },
        { createdAt: decoded.createdAt, id: { lt: decoded.id } },
      ],
    });
  }

  return { AND: and };
}

/** Filtra IDs usando la misma regla de preview que Cartera (active → terminal → null). */
export async function filterCandidateIdsByListPreviewKind(
  organizationId,
  candidateIds,
  previewFilter,
) {
  if (!previewFilter || previewFilter === 'all' || !candidateIds.length) return candidateIds;
  const want =
    previewFilter === 'in_process'
      ? 'active'
      : previewFilter === 'hired'
        ? 'hired'
        : previewFilter === 'rejected'
          ? 'rejected'
          : previewFilter === 'declined'
            ? 'declined'
            : null;
  if (!want) return candidateIds;

  const [activeMap, terminalMap] = await Promise.all([
    buildPrimaryActivePreviewByCandidateId(organizationId, candidateIds, null),
    buildLatestTerminalPreviewByCandidateId(organizationId, candidateIds),
  ]);

  return candidateIds.filter((id) => {
    const preview = resolveCandidateListProcessPreview(activeMap.get(id), terminalMap.get(id));
    return preview?.listPreviewKind === want;
  });
}

async function enrichWorkforceRegisteredCandidateRows(organizationId, rows) {
  const pageIds = rows.map((r) => r.id);
  const [previewMap, terminalPreviewMap] = await Promise.all([
    buildPrimaryActivePreviewByCandidateId(organizationId, pageIds, null),
    buildLatestTerminalPreviewByCandidateId(organizationId, pageIds),
  ]);
  const { buildTagPreviewsByCandidateId } = await import('./recruitmentCandidateTag.service.js');
  const tagPreviewMap = await buildTagPreviewsByCandidateId(organizationId, pageIds, 2);

  return rows.map((r) => {
    const tp = tagPreviewMap.get(r.id) || { tags: [], extraCount: 0 };
    return {
      id: r.id,
      fullName: r.fullName,
      profile: r.profile,
      profileOther: r.profileOther,
      city: r.city,
      state: r.state,
      locality: r.locality,
      neighborhood: r.neighborhood,
      archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      primaryActiveProcess: resolveCandidateListProcessPreview(
        previewMap.get(r.id),
        terminalPreviewMap.get(r.id),
      ),
      tags: tp.tags,
      tagExtraCount: tp.extraCount,
    };
  });
}

export async function listCandidatesRegisteredByWorkforceEmployee(
  organizationId,
  workforceEmployeeId,
  options = {},
) {
  let previewFilter = options.previewFilter || 'all';
  if (!['all', 'in_process', 'hired', 'rejected', 'declined'].includes(previewFilter)) {
    previewFilter = 'all';
  }

  let limit = Number(options.limit);
  if (!Number.isFinite(limit) || limit < 1) {
    limit = WORKFORCE_REGISTERED_CANDIDATES_DEFAULT_LIMIT;
  }
  limit = Math.min(WORKFORCE_REGISTERED_CANDIDATES_MAX_LIMIT, Math.floor(limit));

  const needsPreviewScan = previewFilter === 'hired' || previewFilter === 'rejected' || previewFilter === 'declined';

  if (!needsPreviewScan) {
    const where = buildWorkforceRegisteredCandidatesWhere(organizationId, workforceEmployeeId, {
      previewFilter,
      cursor: options.cursor,
    });
    const rows = await prisma.recruitmentCandidate.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    let nextCursor = null;
    let page = rows;
    if (rows.length > limit) {
      const last = rows[limit - 1];
      nextCursor = encodeListCursor(last.createdAt, last.id);
      page = rows.slice(0, limit);
    }
    return {
      candidates: await enrichWorkforceRegisteredCandidateRows(organizationId, page),
      nextCursor,
    };
  }

  let scanCursor = options.cursor || null;
  const collected = [];
  const batchSize = Math.max(limit * 3, 30);
  const maxRounds = 25;
  let lastBatchHadMoreInDb = false;

  for (let round = 0; round < maxRounds && collected.length <= limit; round += 1) {
    const where = buildWorkforceRegisteredCandidatesWhere(organizationId, workforceEmployeeId, {
      previewFilter: 'all',
      cursor: scanCursor,
    });
    const rows = await prisma.recruitmentCandidate.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: batchSize + 1,
    });
    const hasMoreInDb = rows.length > batchSize;
    lastBatchHadMoreInDb = hasMoreInDb;
    const page = hasMoreInDb ? rows.slice(0, batchSize) : rows;
    if (!page.length) break;

    const ids = page.map((r) => r.id);
    const matchingIds = new Set(
      await filterCandidateIdsByListPreviewKind(organizationId, ids, previewFilter),
    );
    for (const row of page) {
      if (matchingIds.has(row.id)) collected.push(row);
      if (collected.length > limit) break;
    }

    if (collected.length > limit) break;
    if (!hasMoreInDb) break;
    const last = page[page.length - 1];
    scanCursor = encodeListCursor(last.createdAt, last.id);
  }

  let nextCursor = null;
  let page = collected;
  if (collected.length > limit) {
    const last = collected[limit - 1];
    nextCursor = encodeListCursor(last.createdAt, last.id);
    page = collected.slice(0, limit);
  } else if (collected.length === limit && lastBatchHadMoreInDb) {
    const last = collected[limit - 1];
    nextCursor = encodeListCursor(last.createdAt, last.id);
  }

  return {
    candidates: await enrichWorkforceRegisteredCandidateRows(organizationId, page),
    nextCursor,
  };
}

export async function assertRecruitmentCandidateRegisteredByWorkforceEmployee(
  candidateId,
  organizationId,
  workforceEmployeeId,
) {
  const row = await prisma.recruitmentCandidate.findFirst({
    where: { id: candidateId, organizationId },
    select: { id: true, registeredByWorkforceEmployeeId: true },
  });
  if (!row) {
    const err = new Error('NOT_FOUND');
    err.code = 'NOT_FOUND';
    err.message = 'Candidato de reclutamiento no encontrado.';
    throw err;
  }
  if (row.registeredByWorkforceEmployeeId !== workforceEmployeeId) {
    const err = new Error('FORBIDDEN');
    err.code = 'FORBIDDEN';
    err.message = 'No puedes modificar este candidato.';
    throw err;
  }
  return row;
}

export async function listRecruitmentCandidates(organizationId, options = {}) {
  const includeArchived = options.includeArchived === true;
  const archivedOnly = options.archivedOnly === true;
  let limit = Number(options.limit);
  if (!Number.isFinite(limit) || limit < 1) limit = RECRUITMENT_CANDIDATE_LIST_DEFAULT_LIMIT;
  limit = Math.min(RECRUITMENT_CANDIDATE_LIST_MAX_LIMIT, Math.floor(limit));

  const directoryFilters = normalizeCandidateDirectoryFilters(options);
  await assertCandidateDirectoryFilterIds(organizationId, directoryFilters);

  const where = buildCandidateListWhere(organizationId, {
    ...options,
    includeArchived,
    archivedOnly,
    cursor: null,
    directoryFilters,
  });
  const pagedWhere = options.cursor
    ? buildCandidateListWhere(organizationId, {
      ...options,
      includeArchived,
      archivedOnly,
      directoryFilters,
    })
    : where;

  const [rows, total] = await Promise.all([
    prisma.recruitmentCandidate.findMany({
      where: pagedWhere,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        ...registeredByInclude,
        payments: { select: { enabled: true, invoiceStatus: true, teamStatus: true } },
      },
    }),
    prisma.recruitmentCandidate.count({ where }),
  ]);

  let nextCursor = null;
  let page = rows;
  if (rows.length > limit) {
    const last = rows[limit - 1];
    nextCursor = encodeListCursor(last.createdAt, last.id);
    page = rows.slice(0, limit);
  }

  const pageIds = page.map((r) => r.id);
  const summaryMap = await buildApplicationSummariesByCandidateId(organizationId, pageIds);
  const [previewMap, terminalPreviewMap] = await Promise.all([
    buildPrimaryActivePreviewByCandidateId(
      organizationId,
      pageIds,
      options.contextVacancyId || null,
    ),
    buildLatestTerminalPreviewByCandidateId(organizationId, pageIds),
  ]);
  const { buildTagPreviewsByCandidateId } = await import('./recruitmentCandidateTag.service.js');
  const tagPreviewMap = await buildTagPreviewsByCandidateId(organizationId, pageIds, 2);

  return {
    candidates: page.map((r) => {
      const tp = tagPreviewMap.get(r.id) || { tags: [], extraCount: 0 };
      const candidate = serializeRecruitmentCandidate(r, {
        applicationSummary: summaryMap.get(r.id),
        primaryActiveProcess: resolveCandidateListProcessPreview(
          previewMap.get(r.id),
          terminalPreviewMap.get(r.id),
        ),
        tags: tp.tags,
        tagExtraCount: tp.extraCount,
      });
      if (r.payments?.enabled) {
        candidate.payments = {
          invoiceStatus: r.payments.invoiceStatus,
          teamStatus: r.payments.teamStatus,
        };
      }
      return candidate;
    }),
    nextCursor,
    total,
  };
}

export async function createRecruitmentCandidate(
  organizationId,
  payload,
  { registeredByWorkforceEmployeeId = null, db = prisma } = {},
) {
  const prepared = prepareRecruitmentCandidateWritePayload(payload, { partial: false });
  const row = await db.recruitmentCandidate.create({
    data: {
      organizationId,
      fullName: prepared.fullName,
      profile: prepared.profile,
      profileOther: trimOrNull(prepared.profileOther),
      profileSecondary: trimOrNull(prepared.profileSecondary),
      phone: prepared.phone,
      whatsapp: prepared.whatsapp,
      email: normalizeRecruitmentCandidateEmail(prepared.email),
      curp: prepared.curp,
      city: trimOrNull(prepared.city),
      state: trimOrNull(prepared.state),
      locality: trimOrNull(prepared.locality),
      neighborhood: trimOrNull(prepared.neighborhood),
      source: trimOrNull(prepared.source),
      sourceOther: trimOrNull(prepared.sourceOther),
      registeredByWorkforceEmployeeId: registeredByWorkforceEmployeeId || null,
    },
    include: registeredByInclude,
  });
  return serializeRecruitmentCandidate(row, {
    applicationSummary: emptyRecruitmentCandidateApplicationSummary(),
  });
}

export async function getRecruitmentCandidate(organizationId, candidateId) {
  await assertRecruitmentCandidateInOrg(candidateId, organizationId);

  const [candidateRow, applications, resumeRow] = await Promise.all([
    prisma.recruitmentCandidate.findFirst({
      where: { id: candidateId, organizationId },
      include: { ...registeredByInclude, payments: true },
    }),
    prisma.recruitmentApplication.findMany({
      where: { organizationId, candidateId },
      include: {
        vacancy: { select: { id: true, title: true, clientName: true, status: true } },
        stage: { select: { id: true, key: true, name: true } },
        employmentExit: true,
        stageEvents: {
          select: { id: true, createdAt: true, toStage: { select: { key: true } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { appliedAt: 'desc' }],
    }),
    prisma.recruitmentCandidateResume.findFirst({
      where: { organizationId, candidateId },
    }),
  ]);

  const appIds = applications.map((a) => a.id);
  const { buildApplicationInterviewRows, listInterviewEventsForApplications } = await import(
    './recruitmentApplicationInterviewEvent.service.js'
  );
  const interviewEventsByAppId = await listInterviewEventsForApplications(organizationId, appIds);

  const summaryMap = await buildApplicationSummariesByCandidateId(organizationId, [candidateId]);
  const { listRecruitmentCandidateTagAssignments } = await import(
    './recruitmentCandidateTag.service.js'
  );
  const assignedTags = await listRecruitmentCandidateTagAssignments(organizationId, candidateId);

  return {
    ...serializeRecruitmentCandidate(candidateRow, {
      applicationSummary: summaryMap.get(candidateId),
      assignedTags,
    }),
    payments: serializeCandidatePayments(candidateRow.payments),
    resume: serializeResumeMetadata(resumeRow),
    applications: applications.map((row) => {
      const interviewEvents = interviewEventsByAppId.get(row.id) || [];
      return {
        ...serializeCandidateApplicationProcess(row),
        interviewEvents,
        interviews: buildApplicationInterviewRows(row, interviewEvents),
        lastInterviewEvent: interviewEvents[0] || null,
      };
    }),
  };
}

export async function updateRecruitmentCandidate(organizationId, candidateId, patch) {
  const existing = await assertRecruitmentCandidateInOrg(candidateId, organizationId);
  const data = {};
  if (patch.fullName != null) {
    data.fullName = normalizeRecruitmentCandidateFullName(patch.fullName);
  }
  if (patch.profile != null) {
    const pf = resolveRecruitmentCandidateProfileFields(patch.profile, patch.profileOther);
    data.profile = pf.profile;
    data.profileOther = pf.profileOther;
  }
  if (patch.profileSecondary !== undefined) {
    data.profileSecondary = resolveRecruitmentCandidateProfileSecondary(
      patch.profileSecondary,
      patch.profileSecondaryOther,
    );
  }
  const phones = resolveRecruitmentCandidatePhoneFields({
    whatsapp:
      patch.whatsapp !== undefined
        ? patch.whatsapp
        : existing.whatsapp || existing.phone,
    phone:
      patch.phone !== undefined
        ? patch.phone
        : existing.whatsapp && existing.phone !== existing.whatsapp
          ? existing.phone
          : null,
  });
  data.whatsapp = phones.whatsapp;
  data.phone = phones.phone;
  if (patch.email !== undefined) {
    data.email = normalizeRecruitmentCandidateEmail(patch.email);
  }
  if (patch.curp !== undefined) {
    data.curp = normalizeRecruitmentCandidateCurp(patch.curp);
  }
  const contactTouched =
    patch.whatsapp !== undefined ||
    patch.phone !== undefined ||
    patch.email !== undefined ||
    patch.curp !== undefined;
  // Sin bypass allowDuplicate en PATCH: solo create admite persona distinta a propósito.
  if (contactTouched) {
    const matches = await findPotentialDuplicateRecruitmentCandidates(
      organizationId,
      {
        email: data.email !== undefined ? data.email : existing.email,
        phone: data.phone,
        whatsapp: data.whatsapp,
        curp: data.curp !== undefined ? data.curp : existing.curp,
      },
      { excludeCandidateId: candidateId },
    );
    assertNoStrongRecruitmentDuplicates(matches, { curpConflict: matches.curpConflict === true });
  }
  if (patch.city !== undefined) data.city = trimOrNull(patch.city);
  if (patch.state !== undefined) data.state = trimOrNull(patch.state);
  if (patch.locality !== undefined) data.locality = trimOrNull(patch.locality);
  if (patch.neighborhood !== undefined) data.neighborhood = trimOrNull(patch.neighborhood);
  if (patch.source !== undefined) {
    const sf = resolveRecruitmentCandidateSourceFields(patch.source, patch.sourceOther);
    data.source = sf.source;
    data.sourceOther = sf.sourceOther;
  }
  const row = await prisma.$transaction(async (tx) => {
    await lockRecruitmentCandidateForProcessChange(tx, candidateId);
    if (patch.archived === true || patch.archived === false) {
      await tx.recruitmentCandidate.update({
        where: { id: candidateId },
        data: { autoArchiveEligibleAt: null },
      });
    }
    if (patch.archived === true) {
      await assertCandidateCanBeArchived(tx, { organizationId, candidateId });
      data.archivedAt = new Date();
      data.autoArchiveEligibleAt = null;
    }
    if (patch.archived === false) {
      data.archivedAt = null;
      data.autoArchiveEligibleAt = null;
    }
    return tx.recruitmentCandidate.update({
      where: { id: candidateId },
      data,
    });
  });
  const summaryMap = await buildApplicationSummariesByCandidateId(organizationId, [candidateId]);
  return serializeRecruitmentCandidate(row, { applicationSummary: summaryMap.get(candidateId) });
}
