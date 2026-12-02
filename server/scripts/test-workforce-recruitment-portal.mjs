/**
 * Mi espacio de trabajo — registro de candidatos desde portal Workforce.
 * node server/scripts/test-workforce-recruitment-portal.mjs
 */
import dotenv from 'dotenv';
import fs from 'fs';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { spawnSync } from 'node:child_process';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(serverDir, '.env') });
if (!process.env.SESSION_SECRET) process.env.SESSION_SECRET = 'wf-rec-portal-test';
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://127.0.0.1:5432/mind24_timeclock_test';
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const schema = fs.readFileSync(path.join(root, 'server/prisma/schema.prisma'), 'utf8');
const publicRoutes = fs.readFileSync(
  path.join(root, 'server/src/routes/timeclock.public.routes.js'),
  'utf8',
);
const portalSvc = fs.readFileSync(
  path.join(root, 'server/src/services/workforceRecruitmentPortal.service.js'),
  'utf8',
);
const candSvc = fs.readFileSync(
  path.join(root, 'server/src/services/recruitmentCandidate.service.js'),
  'utf8',
);
const resumeSvc = fs.readFileSync(
  path.join(root, 'server/src/services/recruitmentCandidateResume.service.js'),
  'utf8',
);

let failed = 0;
function check(cond, msg) {
  if (!cond) {
    console.error(`  FAIL  ${msg}`);
    failed += 1;
  } else {
    console.log(`  OK  ${msg}`);
  }
}

console.log('\n=== Mi espacio / registro candidatos — estático ===\n');

check(/Mi espacio de trabajo/.test(indexHtml), 'título Mi espacio de trabajo');
check(!/class="tc-emp-title">Mi jornada</.test(indexHtml), 'sin título Mi jornada en portal');
check(/tcEmpOpenRegisterCandidate/.test(indexHtml), 'CTA registrar candidato');
check(/recCandFormApiMode/.test(indexHtml) && /context:'workforce'/.test(indexHtml), 'formulario reutilizado modo workforce');
check(/tcEmpShowCandidateRegisteredSuccess/.test(indexHtml), 'confirmación post-alta');
check(/Sin jornada asignada/.test(indexHtml), 'status admin sin jornada');
check(/tc-dir-jornada--none/.test(indexHtml), 'estilo neutro sin jornada');
check(/attendanceEnabled===false/.test(indexHtml), 'regla attendanceEnabled en directorio');

check(/registeredByWorkforceEmployeeId/.test(schema), 'schema registeredByWorkforceEmployeeId');
check(/RecruitmentCandidateRegisteredBy/.test(schema), 'relación WorkforceEmployee');

check(/\/recruitment\/vacancies/.test(publicRoutes), 'GET vacantes portal');
check(/\/recruitment\/candidates\/resume\/parse/.test(publicRoutes), 'parse CV portal');
check(/\/recruitment\/candidates'/.test(publicRoutes), 'POST candidato portal');
check(/workforceCandidateCreateSchema\.parse/.test(publicRoutes), 'validación sin spoof creador');
check(!/registeredByWorkforceEmployeeId.*req\.body/.test(publicRoutes), 'no lee creador del body');

check(/listActiveVacanciesForWorkforcePortal/.test(portalSvc), 'solo vacantes ACTIVE portal');
check(/status !== 'ACTIVE'/.test(portalSvc), 'rechaza vacante no activa');
check(/registeredByWorkforceEmployeeId: workforceEmployeeId/.test(portalSvc), 'creador desde employee sesión');
check(/allowDuplicate:\s*allowDuplicate === true/.test(portalSvc), 'portal allowDuplicate estricto');
check(!/employmentStartDate/.test(portalSvc), 'portal no acepta ni reenvía fecha de ingreso');
check(!/employmentStartDate/.test(publicRoutes.match(/vacancies\/:vacancyId\/applications[\s\S]{0,800}/)?.[0] || ''), 'attach portal sin employmentStartDate');
check(/stage\?\.key !== 'HIRED'/.test(portalSvc), 'portal no lista etapa HIRED');
check(/Solo un administrador puede registrar una contratación/.test(portalSvc), 'portal rechaza contratar');
check(/attachExistingCandidateToVacancyForWorkforcePortal/.test(portalSvc), 'portal asigna ficha existente');
check(/Registrar persona distinta/.test(indexHtml), 'portal comparte copy persona distinta');
check(/Usar candidato existente/.test(indexHtml), 'portal comparte usar existente');
check(
  /vacancies\/.+\/applications/.test(publicRoutes) &&
    /attachExistingCandidateToVacancyForWorkforcePortal/.test(publicRoutes),
  'POST applications portal para usar existente',
);

check(/serializeRegisteredByWorkforceEmployee/.test(candSvc), 'serializa registrado por');
check(/registeredByInclude/.test(candSvc), 'include en list/detail');

check(/vacancies\?status=ACTIVE/.test(indexHtml), 'admin picker solo ACTIVE');
check(!/clientName\?' · '\+v\.clientName/.test(indexHtml.match(/recCandEnsureVacancyPickerOptions[\s\S]{0,900}/)?.[0] || ''), 'opción vacante solo título');

check(/Registrado por/.test(indexHtml), 'copy registrado por en expediente');
check(/recCandRegisteredByMetaHtml/.test(indexHtml), 'metadata registrado por en cartera');

check(/\/api\/timeclock\/public\/recruitment\/candidates\/resume\/parse/.test(indexHtml), 'CV parse URL portal');
check(/apiContext:'workforce'/.test(indexHtml), 'upload CV fuerza contexto workforce');
check(/\/api\/timeclock\/public\/recruitment\/candidates\/.*\/resume/.test(indexHtml), 'upload CV URL portal');
check(/id="tc-ws-panel-candidates"[^>]*aria-labelledby="tc-ws-tab-candidates"/.test(indexHtml) && /tcEmpLoadMyCandidates/.test(indexHtml), 'panel Candidatos identificado por su pestaña');
check(/previewFilter/.test(indexHtml.match(/function tcEmpLoadMyCandidates[\s\S]*?^function /m)?.[0] || ''), 'filtros Mis candidatos en query');
check(/\/recruitment\/my-candidates/.test(publicRoutes), 'GET my-candidates portal');
check(/listMyCandidatesForWorkforcePortal/.test(portalSvc), 'servicio Mis candidatos');
check(/listCandidatesRegisteredByWorkforceEmployee/.test(candSvc), 'listado por registeredByWorkforceEmployeeId');
check(/assertRecruitmentCandidateRegisteredByWorkforceEmployee/.test(candSvc), 'resume upload solo propio candidato');
check(/uploadedByWorkforceEmployeeId/.test(resumeSvc), 'CV workforce persiste uploader empleado');
check(/filterCandidateIdsByListPreviewKind/.test(candSvc), 'filtros preview reutilizados');

const wfCreateFn = indexHtml.match(/async function recCandWorkforceCreateAndConfirm[\s\S]*?^async function /m)?.[0] || '';
check(/candFormWorkforceCreatedCandidateId/.test(indexHtml), 'estado partial success candidateId');
check(/recCandWorkforceUploadPendingCvOnly/.test(indexHtml), 'retry solo resume');
check(/tcEmpRetryPendingCvUpload/.test(indexHtml), 'acción Reintentar CV');
check(/tcEmpShowCandidateRegisteredCvPartial/.test(indexHtml), 'UI partial success');
check(/No se pudo guardar el CV/.test(indexHtml), 'mensaje partial success exacto');
check(/CV guardado/.test(indexHtml), 'confirmación CV tras retry');
check(!/catch\(_e\)\{[\s\S]*?candFormPendingCvFile=null/.test(wfCreateFn), 'upload fallido no limpia File');
check(/if\(existingId\)/.test(wfCreateFn), 'segundo submit no vuelve a crear');
const clearCvFn = indexHtml.match(/function recCandFormClearCv[\s\S]*?^function /m)?.[0] || '';
check(!/candFormWorkforceCreatedCandidateId=null/.test(clearCvFn), 'quitar CV no borra candidateId creado');
check(
  /recCandWorkforceClearPartialCvState/.test(
    indexHtml.match(/function tcEmpOpenRegisterCandidate[\s\S]*?^async function /m)?.[0] || '',
  ),
  'Registrar candidato resetea flujo completo',
);

console.log('\n=== Workspace UX V2 — estático ===\n');
check(/\.tc-emp-card--portal\{max-width:1440px/.test(indexHtml), 'workspace ancho desktop');
check(/tc-ws-hero/.test(indexHtml) && /tc-ws-jornada-mini/.test(indexHtml), 'header hero unificado + jornada');
check(/tc-ws-quick-actions/.test(indexHtml) && /tc-ws-quick-novedades/.test(indexHtml), 'barra accesos rápidos + novedades');
check(/tcEmpQuickGoActivities/.test(indexHtml) && /tcEmpQuickRegisterCandidate/.test(indexHtml) && /tcEmpQuickGoCandidates/.test(indexHtml), 'atajos conectados a tabs/modal');
check(/tcEmpQuickGoGoals/.test(indexHtml) && !/id="tc-ws-quick-goals"[^>]*aria-disabled/.test(indexHtml), 'Metas quick action activa');
check(/tc-ws-novedades-popover/.test(indexHtml) && /No tienes novedades pendientes/.test(indexHtml), 'popover Novedades');
check(/tcEmpPortalStorageIdentity/.test(indexHtml) && /tcEmpNovedadesLegacyStorageKey/.test(indexHtml), 'identidad y limpieza storage legacy');
check(!/tcEmpTasks\[0\]\.employeeId/.test(indexHtml.match(/function tcEmpPortalStorageIdentity[\s\S]*?^function /m)?.[0] || ''), 'identidad no depende de tcEmpTasks');
check(/me\.employeeId/.test(indexHtml.match(/function tcEmpPortalStorageIdentity[\s\S]*?^function /m)?.[0] || ''), 'identidad desde tcEmpMe');
check(/tcEmpNovedadesStartPolling\(\)/.test(indexHtml.match(/async function tcEmpLoadMe[\s\S]*?^async function /m)?.[0] || ''), 'polling novedades tras /me');
check(/TC_EMP_NOVEDADES_POLL_MS=20000/.test(indexHtml) && /tcEmpNovedadesPollInFlight/.test(indexHtml), 'polling 20s con guard inFlight');
check(/\/api\/timeclock\/public\/novedades/.test(indexHtml) && /novedades\/unread-count/.test(indexHtml), 'API novedades en frontend');
check(!/tcEmpNovedadesBuildFeed/.test(indexHtml), 'sin feed inferido cliente');
check(/onclick="tcEmpQuickGoGoals\(\)"/.test(indexHtml.match(/id="tc-ws-quick-goals"[^>]*>[\s\S]*?<\/button>/)?.[0] || ''), 'Metas abre tab');
check(/if\(tcEmpNovedadesBound\) return/.test(indexHtml) && /dataset\.tcQuickTipBound/.test(indexHtml), 'listeners quick/novedades no duplicados');
check(/tcEmpNovedadesToggle/.test(indexHtml) && /tcEmpNovedadesClose/.test(indexHtml), 'popover abrir/cerrar');
check(/tcEmpNovedadesPurgeLegacyStorage/.test(indexHtml) && /localStorage\.removeItem/.test(indexHtml.match(/function tcEmpNovedadesPurgeLegacyStorage[\s\S]*?^function /m)?.[0] || ''), 'purge storage legacy sin fuente de verdad');
check(/tc-ws-quick-badge--red/.test(indexHtml) && /tc-ws-quick-badge--violet/.test(indexHtml), 'badges actividades y novedades');
const meFn = publicRoutes.match(/function sessionToPublicMe[\s\S]*?^}/m)?.[0] || '';
check(/employeeId: emp\.id/.test(meFn) && /organizationId: emp\.organizationId/.test(meFn), '/me expone employeeId y organizationId');
const idFnBlock = indexHtml.match(/function tcEmpPortalStorageIdentity[\s\S]*?\n}/)?.[0] || '';
const legacyKeyFnBlock = indexHtml.match(/function tcEmpNovedadesLegacyStorageKey[\s\S]*?\n}/)?.[0] || '';
const runIdentity = new Function(
  'tcEmpMe',
  'tcEmpTasks',
  'location',
  idFnBlock + '\nreturn tcEmpPortalStorageIdentity();',
);
const runLegacyKey = new Function(
  'tcEmpMe',
  'tcEmpTasks',
  'location',
  idFnBlock + legacyKeyFnBlock + '\nreturn tcEmpNovedadesLegacyStorageKey();',
);
const loc = { hostname: 'portal.test' };
check(!/'0'/.test(idFnBlock) && /!me\.employeeId\|\|!me\.organizationId/.test(idFnBlock), 'identidad exige employeeId y organizationId');
check(runIdentity({ employeeId: 'emp-a', organizationId: 'org-z' }, [], loc)?.employeeId === 'emp-a', 'colaborador sin tareas tiene identidad');
check(runLegacyKey({ employeeId: 'emp-a', organizationId: 'org-z' }, [], loc) === 'tc_ws_novedades_v1:portal.test:org-z:emp-a', 'clave legacy para purge');
check(runLegacyKey({ employeeId: 'emp-a' }, [], loc) === null, 'sin organizationId clave null');
check(runLegacyKey({ organizationId: 'org-z' }, [], loc) === null, 'sin employeeId clave null');
check(runLegacyKey(null, [], loc) === null, 'sin sesión clave null');
check(/tcEmpNovedadesResetSessionState/.test(indexHtml) && /tcEmpNovedadesStopPolling/.test(indexHtml), 'reset sesión detiene polling');
check(/document\.hidden/.test(indexHtml.match(/function tcEmpNovedadesPollUnreadCount[\s\S]*?^function /m)?.[0] || ''), 'polling pausa en pestaña oculta');
check(/tc-ws-quick-tip/.test(indexHtml) && /position:fixed/.test(indexHtml.match(/\.tc-ws-quick-tip\{[\s\S]*?\}/)?.[0] || ''), 'tooltips accesos sin clipping');
const wsAppChunk=indexHtml.match(/id="tc-emp-app"[\s\S]*?id="tc-ws-panel-candidates"/)?.[0] || '';
check(/id="tc-ws-tab-goals"/.test(wsAppChunk) && !/>\s*Novedades\s*</.test(wsAppChunk), 'tab Metas visible, Novedades solo quick action');
check(/tcEmpWorkspaceSetTab/.test(indexHtml) && /role="tablist"/.test(indexHtml), 'tabs workspace');
check(/tc-ws-jornada-info-tip/.test(indexHtml) && /no monitorea otras aplicaciones/.test(indexHtml), 'privacidad jornada en tooltip');
check(/\.tc-ws-jornada-mini\[data-jornada-mode=idle\]/.test(indexHtml) && /tcEmpJornadaSetView\('idle'\)/.test(indexHtml), 'tarjeta compacta sin jornada asignada');
check(/tc-ws-jornada-foot/.test(indexHtml) && /tcEmpJornadaSignalHtml/.test(indexHtml), 'pie jornada estable señal');
check(/tcEmpSyncJornadaInfoTip/.test(indexHtml) && /tc-ws-jornada-cta--in/.test(indexHtml), 'leyendas en tooltip y CTA entrada blanco');
check(/tcEmpOpenJornadaInfoTip/.test(indexHtml) && /position:fixed/.test(indexHtml.match(/\.tc-ws-jornada-info-tip\{[\s\S]*?\}/)?.[0] || ''), 'tooltip jornada flotante sin recorte');
check(/:not\(\[data-jornada-mode="done"\]\)[\s\S]*\.tc-ws-jornada-foot\{display:none/.test(indexHtml), 'señal solo en jornada finalizada');
check(!/tc-ws-jornada-hint/.test(indexHtml.match(/id="tc-emp-jornada-mini"[\s\S]*?<\/article>/)?.[0] || ''), 'sin hint fuera de la caja');
check(!/tc-ws-jornada-details/.test(indexHtml.match(/id="tc-emp-jornada-mini"[\s\S]*?<\/article>/)?.[0] || ''), 'sin panel expandible jornada');
check(!/class="tc-ws-attendance-band"/.test(indexHtml), 'sin banda asistencia horizontal grande');
check(/tcEmpMyCandFetchSeq/.test(indexHtml) && /AbortController/.test(indexHtml.match(/function tcEmpLoadMyCandidates[\s\S]*?^function /m)?.[0] || ''), 'stale requests candidatos');
check(/tc-emp-my-cand-list--loading/.test(indexHtml), 'loading listado sin vaciar DOM');
check(!/Cargando…/.test(indexHtml.match(/function tcEmpLoadMyCandidates[\s\S]*?^function /m)?.[0] || ''), 'filtros no reemplazan listado con Cargando');
const wsTabFn = indexHtml.match(/function tcEmpWorkspaceSetTab[\s\S]*?^function /m)?.[0] || '';
check(!/location\.hash/.test(wsTabFn), 'tabs no usan location.hash');
check(/tcEmpMyCandBuildCardHtml/.test(indexHtml) && /tc-emp-my-cand-card-inner/.test(indexHtml), 'cards candidato responsive');
check(/recCandFormatInterviewScheduledAt/.test(indexHtml.match(/function tcEmpMyCandInterviewHtml[\s\S]*?^function /m)?.[0] || ''), 'entrevista en card reutiliza helper TZ');

console.log('\n=== Workspace UX V2.1 — polish ===\n');
check(/let tcEmpMyCandFilter='in_process'/.test(indexHtml), 'filtro inicial in_process');
check(/tcEmpMyCandFilterUserPicked/.test(indexHtml), 'flag selección manual de filtro');
const setFilterFn = indexHtml.match(/function tcEmpMyCandSetFilter[\s\S]*?^function /m)?.[0] || '';
check(/tcEmpMyCandFilterUserPicked=true/.test(setFilterFn), 'click filtro marca selección manual');
const tabFn = indexHtml.match(/function tcEmpWorkspaceSetTab[\s\S]*?^function /m)?.[0] || '';
check(!/tcEmpMyCandFilter/.test(tabFn), 'cambio tab no resetea filtro');
check(/tc-ws-attendance-dot--live/.test(indexHtml), 'indicador jornada activa verde');
check(!/Cargando…/.test(indexHtml.match(/function tcEmpLoadMyCandidates[\s\S]*?^function /m)?.[0] || ''), 'filtros sin vaciar listado');
check(/tcEmployeeBoot[\s\S]*?tcEmpMyCandFilter='in_process'/.test(indexHtml), 'reload checador vuelve a in_process');

console.log('\n=== Workspace UX V2.2 — jornada compacta ===\n');
check(/function tcShiftDurationSeconds/.test(indexHtml), 'helper duración jornada');
check(/Math\.floor\(Number\(sec\)/.test(indexHtml.match(/function tcFmtDuration[\s\S]*?^function /m)?.[0] || ''), 'tcFmtDuration sin decimales');
check(
  /tcFmtDurationHuman\(sec\)/.test(indexHtml.match(/function tcEmpRender\(\)[\s\S]*?^function /m)?.[0] || ''),
  'jornada finalizada human readable',
);
check(/tc-ws-jornada-view-live/.test(indexHtml) && /tc-ws-jornada-view-done/.test(indexHtml), 'vistas jornada live/done');
check(/tcEmpWorkspaceUpdateTabBadges/.test(indexHtml), 'contador actividades solo en tab');
check(!/tc-ws-hoy-label/.test(indexHtml), 'sin bloque Hoy en header');
check(/tc-emp-attendance-idle/.test(indexHtml) && /Sin jornada asignada/.test(indexHtml), 'sin jornada asignada compacto');
check(/onclick="tcEmpPrimaryAction\(\)"/.test(indexHtml), 'CTA entrada/salida intacto');

console.log('\n=== Workspace UX V2.3 — shell estable + duración ===\n');
check(/#tc-emp-app\{width:100%;min-width:0/.test(indexHtml), 'shell workspace ancho estable');
check(/\.tc-ws-panel-scroll/.test(indexHtml) && /tc-ws-panel-activities-scroll/.test(indexHtml) && /tc-ws-cand-list-scroll/.test(indexHtml), 'paneles operativos con scroll');
check(/\.tc-ws-stage\{position:relative;height:clamp\(300px,calc\(100dvh - \d+px\),640px\)/.test(indexHtml), 'stage estable según el espacio disponible');
check(/tc-ws-stage \.tc-ws-panel:not\(\[hidden\]\)\{position:absolute/.test(indexHtml), 'paneles mismo viewport al cambiar tab');
check(/\.tc-emp-shell--portal\{min-height:100dvh/.test(indexHtml), 'portal puede desplazarse en ventanas de poca altura');
check(/id="tc-ws-vacancies-toggle"[^>]*aria-expanded="false"/.test(indexHtml) && /tcEmpSetVacanciesOpen\(tcEmpVacanciesWide.matches\)/.test(indexHtml), 'vacantes visibles en escritorio y plegadas en móvil por defecto');
check(/@media\(max-width:899px\)[\s\S]*?\.tc-ws-panel-scroll\{[^}]*overflow:visible/.test(indexHtml), 'mobile sin scroll interno');
check(/function tcEmpWorkspaceResetPanelScroll/.test(indexHtml), 'reset scroll panel');
const resetScrollFn = indexHtml.match(/function tcEmpWorkspaceResetPanelScroll[\s\S]*?^function /m)?.[0] || '';
check(/scrollTop\s*=\s*0/.test(resetScrollFn), 'reset scrollTop panel');
check(/tcEmpWorkspaceResetPanelScroll\(next\)/.test(indexHtml.match(/function tcEmpWorkspaceSetTab[\s\S]*?^function /m)?.[0] || ''), 'cambio tab resetea scroll panel');
check(/tcEmpWorkspaceResetPanelScroll\('candidates'\)/.test(indexHtml.match(/function tcEmpMyCandSetFilter[\s\S]*?^function /m)?.[0] || ''), 'cambio filtro resetea scroll candidatos');
check(/\.tc-emp-my-cand-empty\{[^}]*min-height:120px/.test(indexHtml), 'empty state conserva altura');

console.log('\n=== Mis candidatos — nota de archivado (vacío) ===\n');
const rejectedNoteCopy =
  'Los candidatos rechazados dejan de mostrarse aquí cuando su proceso es archivado. Su historial permanece disponible para el administrador.';
const declinedNoteCopy =
  'Los candidatos que declinaron dejan de mostrarse aquí cuando su proceso es archivado. Su historial permanece disponible para el administrador.';
const archiveNoteFn = indexHtml.match(/function tcEmpMyCandArchiveNoteText[\s\S]*?^function /m)?.[0] || '';
const emptyHtmlFn = indexHtml.match(/function tcEmpMyCandEmptyHtml[\s\S]*?^function /m)?.[0] || '';
check(/function tcEmpMyCandArchiveNoteText/.test(indexHtml) && /function tcEmpMyCandEmptyHtml/.test(indexHtml), 'helpers de vacío y nota');
check(indexHtml.includes(rejectedNoteCopy) && indexHtml.includes(declinedNoteCopy), 'copy exacto Rechazados y Declinados');
check(!/se eliminan|se borran|desaparecen automáticamente después de 24 horas/i.test(archiveNoteFn), 'sin copy de borrado ni plazo fijo de 24 h');
check(/tcEmpMyCandEmptyHtml\(tcEmpMyCandFilter\)/.test(indexHtml), 'el vacío de Mis candidatos usa el helper con nota');
check(/tcSvgInfoCircle\(\)/.test(emptyHtmlFn) && /role="note"/.test(emptyHtmlFn), 'nota con SVG informativo y role=note');
const workspaceEmptyFn = indexHtml.match(/function tcEmpWorkspaceEmptyHtml[\s\S]*?^}/m)?.[0] || '';
check(/tcEmpWorkspaceEmptyHtml\('admin-art-candidate',msg,/.test(emptyHtmlFn) &&
  /tcEsc\(message\)/.test(workspaceEmptyFn) && /tcEsc\(note\)/.test(emptyHtmlFn), 'el vacío comparte presentación y conserva el escape del mensaje y la nota');
check(/stroke="currentColor"/.test(indexHtml.match(/function tcSvgInfoCircle[\s\S]*?\n}/)?.[0] || ''), 'SVG informativo usa currentColor');
check(
  /archivedAt:\s*null/.test(candSvc.match(/export function buildWorkforceRegisteredCandidatesWhere[\s\S]*?\n}/)?.[0] || ''),
  'consulta portal excluye archivados',
);
check(
  indexHtml === fs.readFileSync(path.join(root, 'server/public/index.html'), 'utf8'),
  'index.html y server/public/index.html son idénticos',
);

const humanFnBlock = indexHtml.match(/function tcFmtDurationHuman[\s\S]*?^function /m)?.[0] || '';
check(/Math\.floor\(n\/60\)/.test(humanFnBlock), 'duración humana por minutos completos');
check(/return tcFmtDurationHuman\(sec\)/.test(indexHtml.match(/function tcEmpElapsed[\s\S]*?^function /m)?.[0] || ''), 'jornada en curso sin segundos HH:MM:SS');
const runHuman = new Function(
  humanFnBlock.replace(/\nfunction $/, '') + '\nreturn tcFmtDurationHuman;',
)();
check(runHuman(1768) === '29 min', '29m28s → 29 min');
check(runHuman(3599) === '59 min', '59m59s → 59 min');
check(runHuman(3600) === '1 h 00 min', '1h00m → 1 h 00 min');
check(runHuman(3849) === '1 h 04 min', '1h04m09s → 1 h 04 min');
check(!/\d\.\d/.test(runHuman(1768.581)), 'duración sin decimales');
check(!/:\d{2}:\d{2}/.test(indexHtml.match(/function tcEmpRender[\s\S]*?^function /m)?.[0] || ''), 'render jornada no usa HH:MM:SS en mini card');

console.log('\n=== Schema portal — unit ===\n');

const { workforceCandidateCreateSchema } = await import(
  '../src/services/workforceRecruitmentPortal.service.js'
);
let spoofRejected = false;
try {
  workforceCandidateCreateSchema.parse({
    fullName: 'Juan Pérez',
    profile: 'Ventas',
    whatsapp: '5512345678',
    registeredByWorkforceEmployeeId: 'emp-spoof',
  });
} catch {
  spoofRejected = true;
}
check(spoofRejected, 'schema strict rechaza registeredBy en body');
const withCurp = workforceCandidateCreateSchema.parse({
  fullName: 'Juan Pérez',
  profile: 'Ventas',
  whatsapp: '5512345678',
  curp: 'gose900101hqrtmn09',
});
check(withCurp.curp === 'gose900101hqrtmn09', 'portal acepta CURP opcional');
let orgSpoofRejected = false;
try {
  workforceCandidateCreateSchema.parse({
    fullName: 'Juan Pérez',
    profile: 'Ventas',
    whatsapp: '5512345678',
    organizationId: 'org-spoof',
  });
} catch {
  orgSpoofRejected = true;
}
check(orgSpoofRejected, 'portal rechaza organizationId en el body');
check(/delete candidatePublic\.curp/.test(portalSvc), 'alta de colaborador no devuelve CURP');

console.log('\n=== Notas Workforce — unit ===\n');

const { resolveRecruitmentCandidateNoteAuthorName } = await import(
  '../src/services/recruitmentCandidateNote.service.js'
);
check(
  resolveRecruitmentCandidateNoteAuthorName({
    author: { fullName: 'Admin Uno' },
    legacyImport: false,
  }) === 'Admin Uno',
  'autor admin User',
);
check(
  resolveRecruitmentCandidateNoteAuthorName({
    authorWorkforceEmployee: { fullName: 'Jonathan Pérez' },
    legacyImport: false,
  }) === 'Jonathan Pérez',
  'autor WorkforceEmployee',
);
check(
  resolveRecruitmentCandidateNoteAuthorName({
    author: { fullName: 'Admin' },
    authorWorkforceEmployee: { fullName: 'Colaborador' },
    legacyImport: false,
  }) === 'Admin',
  'prioridad User sobre Workforce',
);
check(
  resolveRecruitmentCandidateNoteAuthorName({ legacyImport: true }) === 'Observación migrada',
  'legacy Observación migrada',
);
check(
  resolveRecruitmentCandidateNoteAuthorName({
    authorWorkforceEmployee: { fullName: 'Jonathan Pérez' },
    legacyImport: false,
  }) === 'Jonathan Pérez',
  'workforce no se muestra como migrada',
);
check(
  resolveRecruitmentCandidateNoteAuthorName({ legacyImport: false }) === null,
  'sin autor → null (UI —)',
);

const portalNoteBlock = fs.readFileSync(
  path.join(root, 'server/src/services/workforceRecruitmentPortal.service.js'),
  'utf8',
);
check(/authorWorkforceEmployeeId:\s*workforceEmployeeId/.test(portalNoteBlock), 'nota inicial atribuye workforce');
check(!/authorWorkforceEmployeeId.*req\.body/.test(publicRoutes), 'portal no lee autor nota del body');

console.log('\n=== Integración (DB) ===\n');

function cookieHeaderFromResponse(res, name) {
  const raw = res.headers.getSetCookie?.() || [];
  const list = raw.length ? raw : res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : [];
  for (const c of list) {
    const m = c.match(new RegExp(`${name}=([^;]+)`));
    if (m) return `${name}=${m[1]}`;
  }
  return '';
}

async function jsonFetch(base, urlPath, { method = 'GET', body, cookie, headers = {} } = {}) {
  const hdr = { ...headers };
  if (cookie) hdr.Cookie = cookie;
  if (body != null && !(body instanceof FormData)) {
    hdr['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(base + urlPath, { method, headers: hdr, body });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { res, data, text };
}

let dbOk = false;
try {
  const { prisma } = await import('../src/db/client.js');
  await prisma.$queryRaw`SELECT 1`;
  dbOk = true;
} catch (e) {
  console.log('  SKIP integration:', e.message?.split('\n')[0] || e);
}

if (dbOk) {
  const { prisma } = await import('../src/db/client.js');
  try {
    await prisma.$executeRawUnsafe(
      fs.readFileSync(
        path.join(root, 'server/prisma/migrations/20261103203000_recruitment_candidate_curp/migration.sql'),
        'utf8',
      ),
    );
  } catch {
    /* ya aplicada */
  }
  const { createApp } = await import('../src/app.js');
  const { hashPassword } = await import('../src/services/auth.service.js');
  const { generateTimeclockAccessToken } = await import('../src/services/timeclockToken.service.js');
  const { ensureOrganizationRecruitmentStages } = await import('../src/services/recruitmentStage.service.js');
  const { getRecruitmentCandidate } = await import('../src/services/recruitmentCandidate.service.js');

  const suffix = crypto.randomBytes(4).toString('hex');
  const org = await prisma.organization.create({
    data: { name: `WF Rec ${suffix}`, empresaPortalEnabled: true, credits: 0 },
  });
  await ensureOrganizationRecruitmentStages(org.id);
  const pass = 'TestAdmin1!';
  const admin = await prisma.user.create({
    data: {
      email: `wf-rec-admin-${suffix}@example.com`,
      passwordHash: await hashPassword(pass),
      fullName: 'Admin',
      role: 'empresa_admin',
      organizationId: org.id,
    },
  });
  const { token: tokA, hash: hashA } = generateTimeclockAccessToken();
  const empA = await prisma.workforceEmployee.create({
    data: {
      organizationId: org.id,
      fullName: 'Reclutador A',
      timezone: 'America/Mexico_City',
      accessTokenHash: hashA,
      tokenVersion: 1,
      isActive: true,
    },
  });
  const { token: tokB, hash: hashB } = generateTimeclockAccessToken();
  const empB = await prisma.workforceEmployee.create({
    data: {
      organizationId: org.id,
      fullName: 'Reclutador B',
      timezone: 'America/Mexico_City',
      accessTokenHash: hashB,
      tokenVersion: 1,
      isActive: true,
    },
  });

  const app = createApp();
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const exA = await jsonFetch(base, '/api/timeclock/public/exchange', {
      method: 'POST',
      body: { token: tokA },
    });
    const tcA = cookieHeaderFromResponse(exA.res, 'mind24.tc.sid');
    check(exA.res.status === 200 && tcA, 'sesión colaborador A');

    const create = await jsonFetch(base, '/api/timeclock/public/recruitment/candidates', {
      method: 'POST',
      cookie: tcA,
      body: {
        fullName: `CV Persist ${suffix}`,
        profile: 'Ventas',
        whatsapp: '5512345678',
      },
    });
    check(create.res.status === 201 && create.data.candidate?.id, 'POST candidato workforce');
    check(!Object.prototype.hasOwnProperty.call(create.data.candidate, 'curp'), 'alta pública sin CURP en el JSON');
    const candId = create.data.candidate.id;

    const pdfBody = Buffer.from('%PDF-1.4 wf rec test');
    const fd = new FormData();
    fd.append('file', new Blob([pdfBody], { type: 'application/pdf' }), 'cv-test.pdf');
    const up = await jsonFetch(
      base,
      `/api/timeclock/public/recruitment/candidates/${candId}/resume`,
      { method: 'POST', cookie: tcA, body: fd },
    );
    check(up.res.status === 201 && up.data.resume?.candidateId === candId, 'POST resume mismo candidato');

    const create2 = await jsonFetch(base, '/api/timeclock/public/recruitment/candidates', {
      method: 'POST',
      cookie: tcA,
      body: {
        fullName: `CV Retry ${suffix}`,
        profile: 'Ventas',
        whatsapp: '5512345699',
      },
    });
    const candId2 = create2.data.candidate?.id;
    check(create2.res.status === 201 && candId2, 'POST candidato para retry CV');
    const beforeResume = await getRecruitmentCandidate(org.id, candId2);
    check(!beforeResume.resume, 'sin CV tras create sin upload');

    const bigBody = Buffer.alloc(11 * 1024 * 1024, 1);
    const fdBad = new FormData();
    fdBad.append('file', new Blob([bigBody], { type: 'application/pdf' }), 'too-big.pdf');
    const upFail = await jsonFetch(
      base,
      `/api/timeclock/public/recruitment/candidates/${candId2}/resume`,
      { method: 'POST', cookie: tcA, body: fdBad },
    );
    check(upFail.res.status >= 400, 'upload CV falla (tamaño)');
    const afterFail = await getRecruitmentCandidate(org.id, candId2);
    check(!afterFail.resume && afterFail.id === candId2, 'candidato persiste tras fallo CV');

    const fdOk = new FormData();
    fdOk.append('file', new Blob([pdfBody], { type: 'application/pdf' }), 'cv-retry.pdf');
    const upRetry = await jsonFetch(
      base,
      `/api/timeclock/public/recruitment/candidates/${candId2}/resume`,
      { method: 'POST', cookie: tcA, body: fdOk },
    );
    check(upRetry.res.status === 201, 'segundo upload solo resume OK');
    const afterRetry = await getRecruitmentCandidate(org.id, candId2);
    check(afterRetry.resume?.originalFileName === 'cv-retry.pdf', 'CV asociado al mismo candidateId');

    const login = await jsonFetch(base, '/api/auth/login', {
      method: 'POST',
      body: { email: admin.email, password: pass },
    });
    const adminCookie = cookieHeaderFromResponse(login.res, 'mind24.sid');
    const detail = await getRecruitmentCandidate(org.id, candId);
    check(detail.resume?.originalFileName === 'cv-test.pdf', 'admin detail incluye CV subido');

    const curpCreate = await jsonFetch(base, '/api/timeclock/public/recruitment/candidates', {
      method: 'POST',
      cookie: tcA,
      body: {
        fullName: `CURP ${suffix}`,
        profile: 'Ventas',
        whatsapp: '5511100099',
        curp: '  go se 900101 hqrtmn09  ',
      },
    });
    check(
      curpCreate.res.status === 201 && !Object.prototype.hasOwnProperty.call(curpCreate.data.candidate || {}, 'curp'),
      'portal persiste CURP sin devolverla',
    );
    const curpDetail = await getRecruitmentCandidate(org.id, curpCreate.data.candidate.id);
    check(curpDetail.curp === 'GOSE900101HQRTMN09', 'admin lee la CURP canónica del alta pública');
    const pubDup = await jsonFetch(base, '/api/timeclock/public/recruitment/candidates/check-duplicates', {
      method: 'POST',
      cookie: tcA,
      body: { curp: 'gose900101hqrtmn09' },
    });
    check(
      pubDup.data?.curpConflict === true &&
        (pubDup.data.candidates || []).every((c) => !Object.prototype.hasOwnProperty.call(c, 'curp')),
      'duplicado público misma org sin exponer CURP',
    );

    const crossUp = await jsonFetch(
      base,
      `/api/timeclock/public/recruitment/candidates/${candId}/resume`,
      {
        method: 'POST',
        cookie: cookieHeaderFromResponse(
          (
            await jsonFetch(base, '/api/timeclock/public/exchange', {
              method: 'POST',
              body: { token: tokB },
            })
          ).res,
          'mind24.tc.sid',
        ),
        body: fd,
      },
    );
    check(crossUp.res.status === 403 || crossUp.res.status === 404, 'otro employee no sube CV ajeno');

    const listA = await jsonFetch(
      base,
      '/api/timeclock/public/recruitment/my-candidates?previewFilter=all',
      { cookie: tcA },
    );
    check(
      listA.res.status === 200 &&
        listA.data.candidates?.some((c) => c.id === candId) &&
        listA.data.candidates.every((c) => !Object.prototype.hasOwnProperty.call(c, 'curp')),
      'Mis candidatos incluye propio',
    );

    const listB = await jsonFetch(
      base,
      '/api/timeclock/public/recruitment/my-candidates?previewFilter=all',
      {
        cookie: cookieHeaderFromResponse(
          (
            await jsonFetch(base, '/api/timeclock/public/exchange', {
              method: 'POST',
              body: { token: tokB },
            })
          ).res,
          'mind24.tc.sid',
        ),
      },
    );
    check(
      !listB.data.candidates?.some((c) => c.id === candId),
      'employee B no ve candidato de A',
    );

    const vac = await jsonFetch(base, '/api/org/recruitment/vacancies', {
      method: 'POST',
      cookie: adminCookie,
      body: { title: 'Vac WF', clientName: 'C', location: 'Querétaro', positionsTotal: 1 },
    });
    const vacId = vac.data.vacancy?.id;
    const vacancies = await jsonFetch(base, '/api/timeclock/public/recruitment/vacancies', { cookie: tcA });
    const vacancyRow = vacancies.data.vacancies?.find((row) => row.id === vacId);
    check(vacancies.res.status === 200 && vacancyRow?.location === 'Querétaro' &&
      vacancyRow.status === 'ACTIVE' && !('clientName' in vacancyRow), 'vacante activa del portal expone la ubicación');
    await jsonFetch(base, `/api/org/recruitment/vacancies/${vacId}/applications`, {
      method: 'POST',
      cookie: adminCookie,
      body: { candidateId: candId },
    });
    const inProc = await jsonFetch(
      base,
      '/api/timeclock/public/recruitment/my-candidates?previewFilter=in_process',
      { cookie: tcA },
    );
    check(
      inProc.data.candidates?.some((c) => c.id === candId),
      'filtro En proceso',
    );
  } finally {
    server.close();
    await prisma.organization.delete({ where: { id: org.id } });
  }
}

console.log('\n=== Mis candidatos — vacío visual (overflow) ===\n');

function chromePath() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((item) => fs.existsSync(item)) || null;
}

{
  const executablePath = chromePath();
  if (!executablePath) {
    check(false, 'Chrome o Edge local para overflow vacío');
  } else {
    const puppeteer = await import('puppeteer-core');
    const browser = await puppeteer.default.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(indexHtml);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const page = await browser.newPage();
    try {
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const ready = await page.evaluate(
        () => typeof tcEmpMyCandEmptyHtml === 'function' && typeof tcEmpMyCandRenderList === 'function',
      );
      check(ready, 'HTML real expone helpers de Mis candidatos');
      if (ready) {
        const painted = await page.evaluate((copies) => {
          const list = document.getElementById('tc-emp-my-cand-list');
          const panel = document.getElementById('tc-ws-panel-candidates');
          if (panel) panel.hidden = false;
          const snap = (filter) => {
            tcEmpMyCandFilter = filter;
            tcEmpMyCandItems = [];
            tcEmpMyCandRenderList();
            const note = list.querySelector('.tc-emp-my-cand-empty-note');
            const msg = list.querySelector('.tc-emp-my-cand-empty-msg');
            const noteText = note && note.querySelector('.tc-emp-my-cand-empty-note-text');
            const ico = note && note.querySelector('.tc-emp-my-cand-empty-note-ico');
            const svg = ico && ico.querySelector('svg');
            return {
              hasEmpty: !!list.querySelector('.tc-emp-my-cand-empty'),
              hasNote: !!note,
              msg: msg ? msg.textContent : '',
              note: noteText ? noteText.textContent : '',
              noteChildren: noteText ? noteText.children.length : -1,
              imgTags: list.querySelectorAll('img,script').length,
              svgHidden: ico ? ico.getAttribute('aria-hidden') : null,
              svgCurrentColor: svg ? svg.getAttribute('stroke') === 'currentColor' : false,
            };
          };
          const out = {
            rejected: snap('rejected'),
            declined: snap('declined'),
            all: snap('all'),
            in_process: snap('in_process'),
            hired: snap('hired'),
          };
          tcEmpMyCandFilter = 'rejected';
          tcEmpMyCandItems = [{ id: 'c1', fullName: 'Ana <b>Test</b>', profile: 'Ventas', tags: [], createdAt: null }];
          tcEmpMyCandRenderList();
          out.rejectedWithRows = {
            cards: list.querySelectorAll('.tc-emp-my-cand-card').length,
            hasNote: !!list.querySelector('.tc-emp-my-cand-empty-note'),
            nameText: (list.querySelector('.tc-emp-my-cand-name') || {}).textContent || '',
            nameChildren: (list.querySelector('.tc-emp-my-cand-name') || { children: [] }).children.length,
          };
          out.copies = copies;
          return out;
        }, { rejected: rejectedNoteCopy, declined: declinedNoteCopy });

        check(
          painted.rejected.hasEmpty &&
            painted.rejected.hasNote &&
            painted.rejected.msg === 'No hay candidatos rechazados.' &&
            painted.rejected.note === painted.copies.rejected,
          'DOM Rechazados vacío: mensaje + nota',
        );
        check(
          painted.declined.hasEmpty &&
            painted.declined.hasNote &&
            painted.declined.msg === 'No hay candidatos declinados.' &&
            painted.declined.note === painted.copies.declined,
          'DOM Declinados vacío: mensaje + nota',
        );
        check(
          !painted.all.hasNote && !painted.in_process.hasNote && !painted.hired.hasNote,
          'DOM: nota ausente en Todos / En proceso / Contratados',
        );
        check(
          painted.rejectedWithRows.cards === 1 && !painted.rejectedWithRows.hasNote,
          'con resultados no hay nota al pie',
        );
        check(
          painted.rejected.noteChildren === 0 &&
            painted.declined.noteChildren === 0 &&
            painted.rejected.imgTags === 0 &&
            painted.rejected.svgHidden === 'true' &&
            painted.rejected.svgCurrentColor &&
            painted.rejectedWithRows.nameText.includes('<b>') &&
            painted.rejectedWithRows.nameChildren === 0,
          'texto seguro + SVG currentColor/aria-hidden',
        );

        const widths = {};
        for (const width of [1280, 900, 390]) {
          await page.setViewport({ width, height: 800 });
          widths[width] = await page.evaluate((viewport) => {
            const list = document.getElementById('tc-emp-my-cand-list');
            const panel = document.getElementById('tc-ws-panel-candidates');
            if (panel) panel.hidden = false;
            tcEmpMyCandFilter = 'rejected';
            tcEmpMyCandItems = [];
            tcEmpMyCandRenderList();
            const empty = list.querySelector('.tc-emp-my-cand-empty');
            const note = list.querySelector('.tc-emp-my-cand-empty-note');
            return {
              page: document.documentElement.scrollWidth - viewport,
              empty: empty ? empty.scrollWidth - empty.clientWidth : 999,
              note: note ? note.scrollWidth - note.clientWidth : 999,
              noteRight: note ? note.getBoundingClientRect().right - viewport : 999,
            };
          }, width);
        }
        check(
          [1280, 900, 390].every(
            (w) => widths[w].page <= 1 && widths[w].empty <= 1 && widths[w].note <= 1 && widths[w].noteRight <= 1,
          ),
          '1280, 900 y 390: vacío/nota sin desborde horizontal',
        );
      }
    } finally {
      await browser.close();
      server.close();
    }
  }
}

console.log('\n=== Regresiones ===\n');
for (const script of [
  'test-timeclock-frontend-mvp.mjs',
  'test-recruitment-candidates.mjs',
  'test-recruitment-candidate-collaboration.mjs',
]) {
  const r = spawnSync(process.execPath, [path.join(serverDir, 'scripts', script)], {
    cwd: serverDir,
    encoding: 'utf8',
    env: process.env,
  });
  if (r.status !== 0) {
    console.error((r.stdout || '') + (r.stderr || ''));
    check(false, script);
  } else {
    check(true, script);
  }
}

console.log(failed === 0 ? '\n✓ Workforce recruitment portal tests OK.\n' : `\n✗ ${failed} fallo(s).\n`);
process.exit(failed === 0 ? 0 : 1);
