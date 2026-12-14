import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { assertEmpresaAdmin } from '../services/candidate.service.js';
import { createRecruitmentCandidateAndNotify } from '../services/recruitmentCandidateCreate.service.js';
import {
  assertRecruitmentCandidateInOrg,
  findPotentialDuplicateRecruitmentCandidates,
  getRecruitmentCandidate,
  listCandidateDirectoryFilterOptions,
  listRecruitmentCandidates,
  updateRecruitmentCandidate,
} from '../services/recruitmentCandidate.service.js';
import {
  getCandidatePaymentStatusDates,
  listCandidatePaymentHistory,
  updateCandidatePayments,
} from '../services/recruitmentCandidatePayment.service.js';
import {
  RECRUITMENT_CANDIDATE_RESUME_MAX_BYTES,
  assertRecruitmentCandidateResumeInOrg,
  deleteRecruitmentCandidateResume,
  getRecruitmentCandidateResume,
  isAllowedRecruitmentCandidateResumeFile,
  streamRecruitmentCandidateResumeFile,
  uploadRecruitmentCandidateResume,
} from '../services/recruitmentCandidateResume.service.js';
import {
  analyzeRecruitmentResumeUpload,
  recruitmentResumeParseUploadFailure,
} from '../services/recruitmentCandidateResumeParse.service.js';
import {
  RECRUITMENT_VACANCY_EXTRACT_MAX_BYTES,
  RECRUITMENT_VACANCY_EXTRACT_MSG,
  analyzeRecruitmentVacancyFile,
  isDeclaredRecruitmentVacancyExtractFile,
  recruitmentVacancyExtractUploadFailure,
} from '../services/recruitmentVacancyExtract.service.js';
import {
  recruitmentCandidateResumeParseLimiter,
  recruitmentVacancyExtractLimiter,
} from '../middleware/rateLimit.middleware.js';
import {
  createRecruitmentVacancy,
  getRecruitmentVacancy,
  listRecruitmentVacancies,
  updateRecruitmentVacancy,
  getActiveVacancyHeadcount,
} from '../services/recruitmentVacancy.service.js';
import {
  createRecruitmentApplication,
  listRecruitmentApplicationsForVacancy,
  updateRecruitmentApplication,
} from '../services/recruitmentApplication.service.js';
import {
  DECLINE_REASON_KEYS,
  declineRecruitmentApplication,
} from '../services/recruitmentProcessClosure.service.js';
import {
  EMPLOYMENT_EXIT_REASON_MAX,
  registerRecruitmentApplicationEmploymentExit,
} from '../services/recruitmentApplicationEmploymentExit.service.js';
import {
  clearRecruitmentApplicationScheduledHire,
  setRecruitmentApplicationScheduledHire,
} from '../services/recruitmentApplicationScheduledHire.service.js';
import {
  listVacancyAssignees,
  removeVacancyAssignee,
  setVacancyAssignee,
} from '../services/recruitmentVacancyAssignee.service.js';
import {
  RECRUITMENT_VACANCY_STATUSES,
  createOrganizationRecruitmentStage,
} from '../services/recruitmentStage.service.js';
import {
  getVacancyStageConfiguration,
  updateVacancyStageConfiguration,
  listActiveOrganizationRecruitmentStages,
} from '../services/recruitmentVacancyStage.service.js';
import {
  RECRUITMENT_VACANCY_DOCUMENT_CATEGORIES,
  RECRUITMENT_VACANCY_DOCUMENT_MAX_BYTES,
  createRecruitmentVacancyDocument,
  deleteRecruitmentVacancyDocument,
  isAllowedRecruitmentVacancyDocumentFile,
  listRecruitmentVacancyDocuments,
  assertRecruitmentVacancyDocumentInOrg,
  streamRecruitmentVacancyDocumentFile,
} from '../services/recruitmentVacancyDocument.service.js';
import {
  createRecruitmentCandidateNote,
  listRecruitmentCandidateNotes,
  softDeleteRecruitmentCandidateNote,
  updateRecruitmentCandidateNote,
} from '../services/recruitmentCandidateNote.service.js';
import {
  createRecruitmentVacancyNote,
  listRecruitmentVacancyNotes,
  softDeleteRecruitmentVacancyNote,
  updateRecruitmentVacancyNote,
} from '../services/recruitmentVacancyNote.service.js';
import { getRecruitmentMetricsForRequest } from '../services/recruitmentMetrics.service.js';
import {
  assignRecruitmentCandidateTag,
  listRecruitmentCandidateTags,
  removeRecruitmentCandidateTagAssignment,
} from '../services/recruitmentCandidateTag.service.js';

import {
  getRecruitmentInterviewAgenda,
  listRecruitmentInterviewAgendaPending,
  listRecruitmentInterviewAgendaPendingHires,
} from '../services/recruitmentInterviewAgenda.service.js';

const router = Router();

const dateOnlySchema = z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()]);

const vacancyCreateSchema = z.object({
  title: z.string().min(1).max(300),
  clientName: z.string().min(1).max(300),
  location: z.string().max(300).optional().nullable(),
  positionsTotal: z.number().int().min(1).max(9999),
  openedAt: z.string().datetime().optional(),
  targetCoverageDate: dateOnlySchema.optional(),
  status: z.enum(['ACTIVE', 'PAUSED', 'COVERED', 'CLOSED']).optional(),
  jobDescription: z.string().max(100_000).optional().nullable(),
  notes: z.string().max(20_000).optional().nullable(),
});

const recruitmentVacancyDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: RECRUITMENT_VACANCY_DOCUMENT_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    cb(
      isAllowedRecruitmentVacancyDocumentFile(file.mimetype, file.originalname)
        ? null
        : new Error('INVALID_DOCUMENT_FILE'),
      isAllowedRecruitmentVacancyDocumentFile(file.mimetype, file.originalname),
    );
  },
});

const recruitmentVacancyExtractUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: RECRUITMENT_VACANCY_EXTRACT_MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ok = isDeclaredRecruitmentVacancyExtractFile(file.originalname);
    cb(ok ? null : new Error('INVALID_VACANCY_EXTRACT_FILE'), ok);
  },
});

const recruitmentCandidateResumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: RECRUITMENT_CANDIDATE_RESUME_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    cb(
      isAllowedRecruitmentCandidateResumeFile(file.mimetype, file.originalname)
        ? null
        : new Error('INVALID_RESUME_FILE'),
      isAllowedRecruitmentCandidateResumeFile(file.mimetype, file.originalname),
    );
  },
});

const recruitmentCandidateResumeParseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: RECRUITMENT_CANDIDATE_RESUME_MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    cb(
      isAllowedRecruitmentCandidateResumeFile(file.mimetype, file.originalname)
        ? null
        : new Error('INVALID_RESUME_FILE'),
      isAllowedRecruitmentCandidateResumeFile(file.mimetype, file.originalname),
    );
  },
});

const recruitmentVacancyDocumentCategorySchema = z.enum(RECRUITMENT_VACANCY_DOCUMENT_CATEGORIES);

const vacancyPatchSchema = vacancyCreateSchema.partial();

const candidateContactRefine = (data, ctx) => {
  const wa = data.whatsapp != null ? String(data.whatsapp).trim() : '';
  const ph = data.phone != null ? String(data.phone).trim() : '';
  if (!wa && !ph) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Indica WhatsApp o teléfono de contacto.',
      path: ['whatsapp'],
    });
  }
  if (wa && wa.length > 0 && wa.length < 5) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'WhatsApp no válido.',
      path: ['whatsapp'],
    });
  }
  if (ph && ph.length > 0 && ph.length < 5) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Teléfono no válido.',
      path: ['phone'],
    });
  }
};

const candidateWriteFields = {
  fullName: z.string().min(1).max(200),
  profile: z.string().min(1).max(300),
  profileOther: z.string().max(300).optional().nullable(),
  profileSecondary: z.string().max(300).optional().nullable(),
  profileSecondaryOther: z.string().max(300).optional().nullable(),
  whatsapp: z.string().max(40).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  email: z.union([z.string().email(), z.literal(''), z.null()]).optional(),
  curp: z.union([z.string().max(40), z.literal(''), z.null()]).optional(),
  city: z.string().max(120).optional().nullable(),
  state: z.string().max(120).optional().nullable(),
  locality: z.string().max(120).optional().nullable(),
  neighborhood: z.string().max(120).optional().nullable(),
  source: z.string().max(120).optional().nullable(),
  sourceOther: z.string().max(120).optional().nullable(),
  notes: z.string().max(20_000).optional().nullable(),
};

export const candidateCreateSchema = z
  .object({
    ...candidateWriteFields,
    vacancyId: z.string().min(1).max(80).optional().nullable(),
    stageId: z.string().min(1).max(80).optional().nullable(),
    interviewDate: z.string().max(10).optional().nullable(),
    interviewTime: z.string().max(5).optional().nullable(),
    employmentStartDate: z.string().max(10).optional().nullable(),
    /** Solo `true` explícito autoriza crear pese a coincidencia fuerte. */
    allowDuplicate: z.union([z.literal(true), z.literal(false)]).optional(),
  })
  .superRefine(candidateContactRefine);

const candidatePatchSchema = z
  .object({
    ...candidateWriteFields,
    fullName: z.string().min(1).max(200).optional(),
    profile: z.string().min(1).max(300).optional(),
  })
  .partial()
  .omit({ notes: true })
  .extend({
    archived: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.whatsapp !== undefined) {
      const wa = data.whatsapp != null ? String(data.whatsapp).trim() : '';
      if (wa && wa.length < 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'WhatsApp no válido.',
          path: ['whatsapp'],
        });
      }
    }
    if (data.phone !== undefined) {
      const ph = data.phone != null ? String(data.phone).trim() : '';
      if (ph && ph.length < 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Teléfono no válido.',
          path: ['phone'],
        });
      }
    }
  });

router.get('/stages', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const stages = await listActiveOrganizationRecruitmentStages(u.organizationId);
    res.json({ stages });
  } catch (e) {
    next(e);
  }
});

router.get('/meta', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const { resolveOrganizationIanaTimezone } = await import(
      '../services/organizationTimezone.service.js'
    );
    const timeZone = await resolveOrganizationIanaTimezone(u.organizationId);
    res.json({ timeZone });
  } catch (e) {
    next(e);
  }
});

router.post('/stages', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ name: z.string().min(1).max(120) }).parse(req.body);
    const stage = await createOrganizationRecruitmentStage(u.organizationId, body.name);
    res.status(201).json({ stage });
  } catch (e) {
    next(e);
  }
});

router.post('/vacancies', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = vacancyCreateSchema.parse(req.body);
    const vacancy = await createRecruitmentVacancy(u.organizationId, body);
    res.status(201).json({ vacancy });
  } catch (e) {
    next(e);
  }
});

router.post(
  '/vacancies/extract',
  recruitmentVacancyExtractLimiter,
  (req, res, next) => {
    recruitmentVacancyExtractUpload.single('file')(req, res, (err) => {
      if (!err) return next();
      const mapped = recruitmentVacancyExtractUploadFailure(err);
      return res.status(mapped.status).json(mapped.body);
    });
  },
  async (req, res, next) => {
    try {
      await assertEmpresaAdmin(req.session.userId);
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: RECRUITMENT_VACANCY_EXTRACT_MSG.empty,
        });
      }
      const result = await analyzeRecruitmentVacancyFile({
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        mimetype: req.file.mimetype,
      });
      res.json(result);
    } catch (e) {
      if (e && e.message === RECRUITMENT_VACANCY_EXTRACT_MSG.fail) {
        return res.status(400).json({ error: 'VALIDATION_ERROR', message: e.message });
      }
      next(e);
    }
  },
);

router.get('/metrics', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const year = req.query.year != null ? req.query.year : null;
    const month = req.query.month != null ? req.query.month : null;
    const metrics = await getRecruitmentMetricsForRequest(u.organizationId, year, month);
    res.json({ metrics });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    if (status && !RECRUITMENT_VACANCY_STATUSES.includes(status)) {
      const err = new Error('VALIDATION_ERROR');
      err.code = 'VALIDATION_ERROR';
      err.message = 'Filtro status inválido.';
      throw err;
    }
    const vacancies = await listRecruitmentVacancies(u.organizationId, { status });
    const headcount = await getActiveVacancyHeadcount(u.organizationId);
    res.json({ vacancies, headcount });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies/:vacancyId/stages', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const config = await getVacancyStageConfiguration(u.organizationId, req.params.vacancyId);
    res.json(config);
  } catch (e) {
    next(e);
  }
});

router.put('/vacancies/:vacancyId/stages', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ stageIds: z.array(z.string().min(1)).min(1) }).parse(req.body);
    const vacancyStages = await updateVacancyStageConfiguration(
      u.organizationId,
      req.params.vacancyId,
      body.stageIds,
    );
    res.json({ vacancyStages });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies/:id', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const vacancy = await getRecruitmentVacancy(u.organizationId, req.params.id);
    res.json({ vacancy });
  } catch (e) {
    next(e);
  }
});

router.patch('/vacancies/:id', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = vacancyPatchSchema.parse(req.body);
    const vacancy = await updateRecruitmentVacancy(u.organizationId, req.params.id, body);
    res.json({ vacancy });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies/:vacancyId/notes', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const notes = await listRecruitmentVacancyNotes(u.organizationId, req.params.vacancyId);
    res.json({ notes });
  } catch (e) {
    next(e);
  }
});

router.post('/vacancies/:vacancyId/notes', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ body: z.string().min(1).max(20_000) }).parse(req.body ?? {});
    const note = await createRecruitmentVacancyNote(
      u.organizationId,
      req.params.vacancyId,
      u.id,
      body.body,
    );
    res.status(201).json({ note });
  } catch (e) {
    next(e);
  }
});

router.patch('/vacancies/:vacancyId/notes/:noteId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ body: z.string().min(1).max(20_000) }).parse(req.body ?? {});
    const note = await updateRecruitmentVacancyNote(
      u.organizationId,
      req.params.vacancyId,
      req.params.noteId,
      body.body,
    );
    res.json({ note });
  } catch (e) {
    next(e);
  }
});

router.delete('/vacancies/:vacancyId/notes/:noteId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    await softDeleteRecruitmentVacancyNote(
      u.organizationId,
      req.params.vacancyId,
      req.params.noteId,
    );
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies/:vacancyId/documents', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const documents = await listRecruitmentVacancyDocuments(u.organizationId, req.params.vacancyId);
    res.json({ documents });
  } catch (e) {
    next(e);
  }
});

router.post(
  '/vacancies/:vacancyId/documents',
  recruitmentVacancyDocumentUpload.single('file'),
  async (req, res, next) => {
    try {
      const u = await assertEmpresaAdmin(req.session.userId);
      if (!req.file?.buffer?.length) {
        const err = new Error('VALIDATION_ERROR');
        err.code = 'VALIDATION_ERROR';
        err.message = 'Selecciona un archivo admitido (PDF, imagen u Office).';
        throw err;
      }
      const fields = z
        .object({
          displayName: z.string().min(1).max(200),
          category: recruitmentVacancyDocumentCategorySchema.default('OTHER'),
        })
        .parse({
          displayName: req.body?.displayName ?? req.body?.name,
          category: req.body?.category ?? 'OTHER',
        });
      const document = await createRecruitmentVacancyDocument({
        organizationId: u.organizationId,
        vacancyId: req.params.vacancyId,
        uploadedByUserId: u.id,
        displayName: fields.displayName,
        category: fields.category,
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        originalName: req.file.originalname,
      });
      res.status(201).json({ document });
    } catch (e) {
      next(e);
    }
  },
);

router.get('/vacancy-documents/:documentId/file', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const doc = await assertRecruitmentVacancyDocumentInOrg(req.params.documentId, u.organizationId);
    await streamRecruitmentVacancyDocumentFile(req, res, doc, u.organizationId);
  } catch (e) {
    if (e?.code === 'ENOENT') {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Archivo no encontrado.' });
      return;
    }
    next(e);
  }
});

router.delete('/vacancy-documents/:documentId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    await deleteRecruitmentVacancyDocument(u.organizationId, req.params.documentId);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies/:vacancyId/assignees', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const assignees = await listVacancyAssignees(u.organizationId, req.params.vacancyId);
    res.json({ assignees });
  } catch (e) {
    next(e);
  }
});

router.post('/vacancies/:vacancyId/assignees', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z
      .object({
        employeeId: z.string().min(1),
        role: z.enum(['PRIMARY', 'SUPPORT']),
      })
      .parse(req.body);
    const assignee = await setVacancyAssignee({
      organizationId: u.organizationId,
      vacancyId: req.params.vacancyId,
      employeeId: body.employeeId,
      role: body.role,
    });
    res.status(201).json({ assignee });
  } catch (e) {
    next(e);
  }
});

router.delete('/vacancies/:vacancyId/assignees/:assigneeId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    await removeVacancyAssignee(u.organizationId, req.params.vacancyId, req.params.assigneeId);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.post('/candidates/check-duplicates', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z
      .object({
        email: z.union([z.string().email(), z.literal(''), z.null()]).optional(),
        phone: z.union([z.string().max(40), z.literal(''), z.null()]).optional(),
        whatsapp: z.union([z.string().max(40), z.literal(''), z.null()]).optional(),
        curp: z.union([z.string().max(40), z.literal(''), z.null()]).optional(),
        excludeCandidateId: z.string().min(1).max(80).optional(),
      })
      .parse(req.body ?? {});
    const email = body.email && String(body.email).trim() ? body.email : undefined;
    const phone = body.phone && String(body.phone).trim() ? body.phone : undefined;
    const whatsapp =
      body.whatsapp && String(body.whatsapp).trim() ? body.whatsapp : undefined;
    const curp = body.curp && String(body.curp).trim() ? body.curp : undefined;
    if (!email && !phone && !whatsapp && !curp) {
      res.json({ candidates: [], curpConflict: false });
      return;
    }
    let excludeCandidateId;
    if (body.excludeCandidateId) {
      await assertRecruitmentCandidateInOrg(body.excludeCandidateId, u.organizationId);
      excludeCandidateId = body.excludeCandidateId;
    }
    const candidates = await findPotentialDuplicateRecruitmentCandidates(
      u.organizationId,
      { email, phone, whatsapp, curp },
      { excludeCandidateId },
    );
    res.json({
      curpConflict: candidates.curpConflict === true,
      candidates: [...candidates],
    });
  } catch (e) {
    next(e);
  }
});

router.post('/candidates', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = candidateCreateSchema.parse(req.body);
    const initialNote =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    const {
      notes: _legacyNotes,
      vacancyId,
      stageId,
      interviewDate,
      interviewTime,
      employmentStartDate,
      allowDuplicate,
      ...createPayload
    } = body;
    const actorLabel = String(u.fullName || '').trim() || String(u.email || '').trim() || 'Administrador';
    let interviewScheduledAt;
    let interviewTimeSpecified;
    if (vacancyId) {
      const { prisma } = await import('../db/client.js');
      let stageKey = 'NEW';
      if (stageId) {
        const st = await prisma.recruitmentStage.findFirst({
          where: { id: stageId, organizationId: u.organizationId },
          select: { key: true },
        });
        if (st?.key) stageKey = st.key;
      }
      const { resolveInterviewScheduledAtForOrg } = await import(
        '../services/recruitmentInterviewSchedule.service.js'
      );
      const interviewSchedule = await resolveInterviewScheduledAtForOrg(
        u.organizationId,
        { interviewDate, interviewTime },
        { stageKey },
      );
      interviewScheduledAt = interviewSchedule?.scheduledAt ?? undefined;
      interviewTimeSpecified = interviewSchedule?.timeSpecified;
    }
    const { candidate, application } = await createRecruitmentCandidateAndNotify({
      organizationId: u.organizationId,
      payload: createPayload,
      actorKind: 'admin',
      actorLabel,
      vacancyId: vacancyId || null,
      stageId: stageId || null,
      changedByUserId: u.id,
      interviewScheduledAt,
      interviewTimeSpecified,
      employmentStartDate: employmentStartDate || undefined,
      allowDuplicate: allowDuplicate === true,
    });
    if (initialNote) {
      await createRecruitmentCandidateNote(
        u.organizationId,
        candidate.id,
        u.id,
        initialNote,
      );
    }
    res.status(201).json({ candidate, application: application || null });
  } catch (e) {
    next(e);
  }
});

router.get('/candidate-directory-filters', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const options = await listCandidateDirectoryFilterOptions(u.organizationId);
    res.json(options);
  } catch (e) {
    next(e);
  }
});

router.get('/candidates', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
    const archivedOnly = req.query.archivedOnly === '1' || req.query.archivedOnly === 'true';
    const contextVacancyId =
      typeof req.query.contextVacancyId === 'string' && req.query.contextVacancyId.trim()
        ? req.query.contextVacancyId.trim()
        : null;
    const tagId =
      typeof req.query.tagId === 'string' && req.query.tagId.trim()
        ? req.query.tagId.trim()
        : null;
    const stageId =
      typeof req.query.stageId === 'string' && req.query.stageId.trim()
        ? req.query.stageId.trim()
        : null;
    const result = await listRecruitmentCandidates(u.organizationId, {
      includeArchived,
      archivedOnly,
      q: req.query.q,
      profile: req.query.profile,
      profiles: req.query.profiles,
      source: req.query.source,
      sources: req.query.sources,
      tagId,
      tagIds: req.query.tagIds,
      stageId,
      stageIds: req.query.stageIds,
      invoiceStatuses: req.query.invoiceStatuses,
      teamPaymentStatuses: req.query.teamPaymentStatuses,
      recruiterIds: req.query.recruiterIds,
      vacancyIds: req.query.vacancyIds,
      limit: req.query.limit,
      cursor: req.query.cursor,
      contextVacancyId,
    });
    res.json(result);
  } catch (e) {
    next(e);
  }
});

router.post(
  '/candidates/resume/parse',
  recruitmentCandidateResumeParseLimiter,
  (req, res, next) => {
    recruitmentCandidateResumeParseUpload.single('file')(req, res, (err) => {
      if (!err) return next();
      const mapped = recruitmentResumeParseUploadFailure(err);
      return res.status(mapped.status).json(mapped.body);
    });
  },
  async (req, res, next) => {
    try {
      await assertEmpresaAdmin(req.session.userId);
      if (!req.file?.buffer?.length) {
        const err = new Error('VALIDATION_ERROR');
        err.code = 'VALIDATION_ERROR';
        err.message = 'Selecciona un CV para analizar.';
        throw err;
      }
      const result = await analyzeRecruitmentResumeUpload({
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        originalName: req.file.originalname,
      });
      res.json(result);
    } catch (e) {
      next(e);
    }
  },
);

router.get('/candidates/:candidateId/resume', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const resume = await getRecruitmentCandidateResume(u.organizationId, req.params.candidateId);
    res.json({ resume });
  } catch (e) {
    next(e);
  }
});

router.post(
  '/candidates/:candidateId/resume',
  recruitmentCandidateResumeUpload.single('file'),
  async (req, res, next) => {
    try {
      const u = await assertEmpresaAdmin(req.session.userId);
      if (!req.file?.buffer?.length) {
        const err = new Error('VALIDATION_ERROR');
        err.code = 'VALIDATION_ERROR';
        err.message = 'Selecciona un CV admitido (PDF, DOC, DOCX o imagen).';
        throw err;
      }
      const resume = await uploadRecruitmentCandidateResume({
        organizationId: u.organizationId,
        candidateId: req.params.candidateId,
        uploadedByUserId: u.id,
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        originalName: req.file.originalname,
      });
      res.status(201).json({ resume });
    } catch (e) {
      next(e);
    }
  },
);

router.get('/candidates/:candidateId/resume/file', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const doc = await assertRecruitmentCandidateResumeInOrg(
      u.organizationId,
      req.params.candidateId,
    );
    await streamRecruitmentCandidateResumeFile(
      req,
      res,
      doc,
      u.organizationId,
      req.params.candidateId,
    );
  } catch (e) {
    if (e?.code === 'ENOENT') {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Archivo no encontrado.' });
      return;
    }
    next(e);
  }
});

router.delete('/candidates/:candidateId/resume', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    await deleteRecruitmentCandidateResume(u.organizationId, req.params.candidateId);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.get('/candidate-tags', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const tags = await listRecruitmentCandidateTags(u.organizationId);
    res.json({ tags });
  } catch (e) {
    next(e);
  }
});

router.get('/candidates/:candidateId/payments/status-dates', async (req, res, next) => {
  try {
    const user = await assertEmpresaAdmin(req.session.userId);
    await assertRecruitmentCandidateInOrg(req.params.candidateId, user.organizationId);
    const statuses = await getCandidatePaymentStatusDates(user.organizationId, req.params.candidateId);
    res.json({ statuses });
  } catch (error) {
    next(error);
  }
});

router.get('/candidates/:candidateId/payments/history', async (req, res, next) => {
  try {
    const user = await assertEmpresaAdmin(req.session.userId);
    const before = z.coerce.number().int().positive().max(2147483647).optional().parse(req.query.before);
    await assertRecruitmentCandidateInOrg(req.params.candidateId, user.organizationId);
    const history = await listCandidatePaymentHistory(user.organizationId, req.params.candidateId, before);
    res.json(history);
  } catch (error) {
    next(error);
  }
});

router.patch('/candidates/:candidateId/payments', async (req, res, next) => {
  try {
    const user = await assertEmpresaAdmin(req.session.userId);
    const payments = await updateCandidatePayments(
      user.organizationId, req.params.candidateId, user.fullName, req.body,
    );
    res.json({ payments });
  } catch (error) {
    if (error.code === 'CANDIDATE_PAYMENT_CONFLICT') {
      return res.status(409).json({ error: error.code, message: error.message });
    }
    next(error);
  }
});

router.get('/candidates/:candidateId/notes', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const notes = await listRecruitmentCandidateNotes(u.organizationId, req.params.candidateId);
    res.json({ notes });
  } catch (e) {
    next(e);
  }
});

router.post('/candidates/:candidateId/notes', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ body: z.string().min(1).max(20_000) }).parse(req.body ?? {});
    const note = await createRecruitmentCandidateNote(
      u.organizationId,
      req.params.candidateId,
      u.id,
      body.body,
    );
    res.status(201).json({ note });
  } catch (e) {
    next(e);
  }
});

router.patch('/candidates/:candidateId/notes/:noteId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ body: z.string().min(1).max(20_000) }).parse(req.body ?? {});
    const note = await updateRecruitmentCandidateNote(
      u.organizationId,
      req.params.candidateId,
      req.params.noteId,
      body.body,
    );
    res.json({ note });
  } catch (e) {
    next(e);
  }
});

router.delete('/candidates/:candidateId/notes/:noteId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    await softDeleteRecruitmentCandidateNote(
      u.organizationId,
      req.params.candidateId,
      req.params.noteId,
    );
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.post('/candidates/:candidateId/tags', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z.object({ tagId: z.string().min(1) }).parse(req.body ?? {});
    const assignment = await assignRecruitmentCandidateTag(
      u.organizationId,
      req.params.candidateId,
      body.tagId,
      u.id,
    );
    res.status(201).json({ assignment });
  } catch (e) {
    next(e);
  }
});

router.delete('/candidates/:candidateId/tags/:tagId', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    await removeRecruitmentCandidateTagAssignment(
      u.organizationId,
      req.params.candidateId,
      req.params.tagId,
    );
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

router.get('/candidates/:id', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const candidate = await getRecruitmentCandidate(u.organizationId, req.params.id);
    res.json({ candidate });
  } catch (e) {
    next(e);
  }
});

router.patch('/candidates/:id', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = candidatePatchSchema.parse(req.body);
    const candidate = await updateRecruitmentCandidate(u.organizationId, req.params.id, body);
    res.json({ candidate });
  } catch (e) {
    next(e);
  }
});

router.post('/vacancies/:vacancyId/applications', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z
      .object({
        candidateId: z.string().min(1),
        stageId: z.string().min(1).optional(),
        interviewDate: z.string().max(10).optional().nullable(),
        interviewTime: z.string().max(5).optional().nullable(),
        employmentStartDate: z.string().max(10).optional().nullable(),
      })
      .parse(req.body);
    const { prisma } = await import('../db/client.js');
    let stageKey = 'NEW';
    if (body.stageId) {
      const st = await prisma.recruitmentStage.findFirst({
        where: { id: body.stageId, organizationId: u.organizationId },
        select: { key: true },
      });
      if (st?.key) stageKey = st.key;
    }
    const { resolveInterviewScheduledAtForOrg } = await import(
      '../services/recruitmentInterviewSchedule.service.js'
    );
    const interviewSchedule = await resolveInterviewScheduledAtForOrg(
      u.organizationId,
      { interviewDate: body.interviewDate, interviewTime: body.interviewTime },
      { stageKey },
    );
    const application = await createRecruitmentApplication({
      organizationId: u.organizationId,
      vacancyId: req.params.vacancyId,
      candidateId: body.candidateId,
      changedByUserId: u.id,
      initialStageId: body.stageId,
      interviewScheduledAt: interviewSchedule?.scheduledAt ?? undefined,
      interviewTimeSpecified: interviewSchedule?.timeSpecified,
      employmentStartDate: body.employmentStartDate || undefined,
    });
    res.status(201).json({ application });
  } catch (e) {
    next(e);
  }
});

router.get('/vacancies/:vacancyId/applications', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const applications = await listRecruitmentApplicationsForVacancy(u.organizationId, req.params.vacancyId);
    res.json({ applications });
  } catch (e) {
    next(e);
  }
});

router.get('/interview-agenda', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const { month } = z.object({ month: z.string().max(7).optional() }).parse(req.query);
    res.json(await getRecruitmentInterviewAgenda({ organizationId: u.organizationId, month }));
  } catch (e) {
    next(e);
  }
});

router.get('/interview-agenda/pending', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const { cursor } = z.object({ cursor: z.string().max(160).optional() }).parse(req.query);
    res.json(await listRecruitmentInterviewAgendaPending({ organizationId: u.organizationId, cursor }));
  } catch (e) {
    next(e);
  }
});

router.get('/interview-agenda/pending-hires', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    res.json(await listRecruitmentInterviewAgendaPendingHires({ organizationId: u.organizationId }));
  } catch (e) {
    next(e);
  }
});

router.post('/applications/:applicationId/interview-events', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z
      .object({
        eventType: z.enum(['ATTENDED', 'NO_SHOW', 'RESCHEDULED']),
        interviewDate: z.string().max(10).optional().nullable(),
        interviewTime: z.string().max(5).optional().nullable(),
      })
      .parse(req.body);
    const { recordRecruitmentApplicationInterviewEvent } = await import(
      '../services/recruitmentApplicationInterviewEvent.service.js'
    );
    const result = await recordRecruitmentApplicationInterviewEvent({
      organizationId: u.organizationId,
      applicationId: req.params.applicationId,
      eventType: body.eventType,
      createdByUserId: u.id,
      interviewDate: body.interviewDate,
      interviewTime: body.interviewTime,
    });
    res.status(result.unchanged ? 200 : 201).json(result);
  } catch (e) {
    next(e);
  }
});

const interviewScheduleSchema = z
  .object({
    interviewDate: z.string().max(10).optional().nullable(),
    interviewTime: z.string().max(5).optional().nullable(),
    label: z.string().max(80).optional().nullable(),
    comment: z.string().max(500).optional().nullable(),
  })
  .strict();

router.post('/applications/:applicationId/interviews', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = interviewScheduleSchema.parse(req.body || {});
    const { scheduleRecruitmentApplicationInterview } = await import(
      '../services/recruitmentApplicationInterviewEvent.service.js'
    );
    const result = await scheduleRecruitmentApplicationInterview({
      organizationId: u.organizationId,
      applicationId: req.params.applicationId,
      createdByUserId: u.id,
      interviewDate: body.interviewDate,
      interviewTime: body.interviewTime,
      label: body.label,
      comment: body.comment,
    });
    res.status(result.alreadyScheduled ? 200 : 201).json(result);
  } catch (e) {
    next(e);
  }
});

router.post('/applications/:applicationId/interviews/:eventId/actions', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z
      .object({
        action: z.enum(['ATTENDED', 'NO_SHOW', 'CANCELLED', 'RESCHEDULED', 'COMMENT', 'EDIT']),
        interviewDate: z.string().max(10).optional().nullable(),
        interviewTime: z.string().max(5).optional().nullable(),
        label: z.string().max(80).optional().nullable(),
        comment: z.string().max(500).optional().nullable(),
      })
      .strict()
      .parse(req.body || {});
    const { updateRecruitmentApplicationInterview } = await import(
      '../services/recruitmentApplicationInterviewEvent.service.js'
    );
    const result = await updateRecruitmentApplicationInterview({
      organizationId: u.organizationId,
      applicationId: req.params.applicationId,
      eventId: req.params.eventId,
      action: body.action,
      createdByUserId: u.id,
      interviewDate: body.interviewDate,
      interviewTime: body.interviewTime,
      label: body.label,
      comment: body.comment,
    });
    res.json(result);
  } catch (e) {
    next(e);
  }
});

router.patch('/applications/:id', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = z
      .object({
        stageId: z.string().min(1).optional(),
        position: z.number().int().optional(),
        notes: z.string().max(20_000).optional().nullable(),
        interviewDate: z.string().max(10).optional().nullable(),
        interviewTime: z.string().max(5).optional().nullable(),
        clearInterview: z.boolean().optional(),
        /** Día calendario AAAA-MM-DD; obligatorio al pasar a HIRED o al editar ingreso. */
        employmentStartDate: z.string().max(10).optional().nullable(),
      })
      .parse(req.body);
    let interviewScheduledAt;
    let interviewTimeSpecified;
    if (body.clearInterview === true) {
      interviewScheduledAt = null;
    } else if (body.interviewDate !== undefined || body.interviewTime !== undefined) {
      const { prisma } = await import('../db/client.js');
      const existing = await prisma.recruitmentApplication.findFirst({
        where: { id: req.params.id, organizationId: u.organizationId },
        include: { stage: { select: { key: true } } },
      });
      const nextStageKey =
        body.stageId && body.stageId !== existing?.stageId
          ? (
              await prisma.recruitmentStage.findFirst({
                where: { id: body.stageId, organizationId: u.organizationId },
                select: { key: true },
              })
            )?.key
          : existing?.stage?.key;
      const { resolveInterviewScheduledAtForOrg } = await import(
        '../services/recruitmentInterviewSchedule.service.js'
      );
      const dateTrim = body.interviewDate != null ? String(body.interviewDate).trim() : '';
      const timeTrim = body.interviewTime != null ? String(body.interviewTime).trim() : '';
      if (!dateTrim && !timeTrim) interviewScheduledAt = null;
      else {
        const parsed = await resolveInterviewScheduledAtForOrg(
          u.organizationId,
          { interviewDate: body.interviewDate, interviewTime: body.interviewTime },
          { stageKey: nextStageKey },
        );
        interviewScheduledAt = parsed?.scheduledAt ?? null;
        interviewTimeSpecified = parsed?.timeSpecified;
      }
    }
    const application = await updateRecruitmentApplication({
      organizationId: u.organizationId,
      applicationId: req.params.id,
      stageId: body.stageId,
      position: body.position,
      notes: body.notes,
      interviewScheduledAt,
      interviewTimeSpecified,
      employmentStartDate:
        body.employmentStartDate === undefined ? undefined : body.employmentStartDate,
      changedByUserId: u.id,
    });
    const headcount = await getActiveVacancyHeadcount(u.organizationId);
    const { prisma } = await import('../db/client.js');
    const { computeVacancyAgingTrafficLight } = await import(
      '../services/recruitmentVacancy.service.js'
    );
    const vacancyRow = await prisma.recruitmentVacancy.findFirst({
      where: { id: application.vacancyId, organizationId: u.organizationId },
      select: { id: true, status: true },
    });
    const agingTrafficLight = application.vacancyId
      ? await computeVacancyAgingTrafficLight(u.organizationId, application.vacancyId)
      : null;
    res.json({
      application,
      vacancy: vacancyRow
        ? { id: vacancyRow.id, status: vacancyRow.status, agingTrafficLight }
        : null,
      headcount,
    });
  } catch (e) {
    next(e);
  }
});

const declineApplicationSchema = z
  .object({
    reason: z.enum(DECLINE_REASON_KEYS).optional().nullable(),
    note: z.string().max(240).optional().nullable(),
  })
  .strict();

const employmentExitSchema = z
  .object({
    exitDate: z.string().min(1).max(10),
    reason: z.string().min(1).max(EMPLOYMENT_EXIT_REASON_MAX),
    underWarranty: z.boolean(),
  })
  .strict();

router.post('/applications/:id/employment-exit', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = employmentExitSchema.parse(req.body || {});
    const result = await registerRecruitmentApplicationEmploymentExit({
      organizationId: u.organizationId,
      applicationId: req.params.id,
      exitDate: body.exitDate,
      reason: body.reason,
      underWarranty: body.underWarranty,
      registeredByUserId: u.id,
    });
    const headcount = await getActiveVacancyHeadcount(u.organizationId);
    res.json({
      applicationId: result.applicationId,
      employmentStartDate: result.employmentStartDate,
      employmentExit: result.employmentExit,
      application: result.application,
      headcount,
    });
  } catch (e) {
    next(e);
  }
});

const scheduledHireSchema = z
  .object({
    scheduledEmploymentStartDate: z.string().min(1).max(10),
  })
  .strict();

router.put('/applications/:id/scheduled-hire', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = scheduledHireSchema.parse(req.body || {});
    const result = await setRecruitmentApplicationScheduledHire({
      organizationId: u.organizationId,
      applicationId: req.params.id,
      scheduledEmploymentStartDate: body.scheduledEmploymentStartDate,
    });
    res.json({
      applicationId: result.applicationId,
      scheduledEmploymentStartDate: result.scheduledEmploymentStartDate,
      application: result.application,
    });
  } catch (e) {
    next(e);
  }
});

router.delete('/applications/:id/scheduled-hire', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const result = await clearRecruitmentApplicationScheduledHire({
      organizationId: u.organizationId,
      applicationId: req.params.id,
    });
    res.json({
      applicationId: result.applicationId,
      scheduledEmploymentStartDate: null,
      application: result.application,
    });
  } catch (e) {
    next(e);
  }
});

router.post('/applications/:id/decline', async (req, res, next) => {
  try {
    const u = await assertEmpresaAdmin(req.session.userId);
    const body = declineApplicationSchema.parse(req.body || {});
    const result = await declineRecruitmentApplication({
      organizationId: u.organizationId,
      applicationId: req.params.id,
      reason: body.reason,
      note: body.note,
      createdByUserId: u.id,
    });
    const application = result.application;
    const { computeVacancyAgingTrafficLight } = await import(
      '../services/recruitmentVacancy.service.js'
    );
    const agingTrafficLight =
      application?.vacancyId
        ? await computeVacancyAgingTrafficLight(u.organizationId, application.vacancyId)
        : null;
    res.json({
      alreadyClosed: result.alreadyClosed === true,
      application: application
        ? {
            id: application.id,
            candidateId: application.candidateId,
            vacancyId: application.vacancyId,
            stageId: application.stageId,
            closedAt: application.closedAt ? new Date(application.closedAt).toISOString() : null,
            closureOutcome: application.closureOutcome || null,
            closureReason: application.closureReason || null,
            closureNote: application.closureNote || null,
          }
        : null,
      vacancy: application?.vacancyId
        ? { id: application.vacancyId, agingTrafficLight }
        : null,
    });
  } catch (e) {
    next(e);
  }
});

export default router;
