import { createApp } from './app.js';
import { env } from './config/env.js';
import { runBootstrapUsers } from './services/bootstrap.service.js';
import { ensureEvaluationCatalog } from './services/evaluationCatalog.service.js';
import { startRecruitmentCoverageSweep } from './services/recruitmentCoverage.service.js';
import { startDailyGoalsReminderSweep } from './services/workforceDailyGoalsReminder.service.js';
import { startRecruitmentStageNovedadSweep } from './services/workforceRecruitmentNovedad.service.js';
import { startCandidateAutoArchiveSweep } from './services/recruitmentProcessClosure.service.js';
import { startScheduledHireReminderSweep } from './services/recruitmentScheduledHireReminder.service.js';
import { resolveTimeclockPublicLinkBase } from './services/timeclockToken.service.js';
import { startKioskPunchPhotoCleanup } from './services/kioskPunchPhoto.service.js';

const app = createApp();

try {
  await ensureEvaluationCatalog();
} catch (e) {
  console.error('[catalog] error:', e?.message || e);
  if (env.NODE_ENV === 'production') {
    process.exit(1);
  }
}

try {
  await runBootstrapUsers();
} catch (e) {
  console.error('[bootstrap] error:', e?.message || e);
}

app.listen(env.PORT, () => {
  console.log(`Mind24 API listening on :${env.PORT}`);
  startRecruitmentCoverageSweep();
  startDailyGoalsReminderSweep();
  startRecruitmentStageNovedadSweep();
  startCandidateAutoArchiveSweep();
  startScheduledHireReminderSweep();
  startKioskPunchPhotoCleanup();
  try {
    console.log(`[timeclock] public link base: ${resolveTimeclockPublicLinkBase()}`);
  } catch (e) {
    console.warn(`[timeclock] public link base unresolved: ${e?.message || e}`);
  }
});
