/**
 * Recruitment vacantes UI — 1B.1 / 1B.2 / 1B.3 / 1B.4 (estático).
 * node server/scripts/test-recruitment-vacancies-frontend.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'node:child_process';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexHtml = fs.readFileSync(path.join(rootDir, '..', 'index.html'), 'utf8');
const vacancyService = fs.readFileSync(
  path.join(rootDir, 'src/services/recruitmentVacancy.service.js'),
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

const carouselBlock =
  indexHtml.match(/function recRenderCarousel[\s\S]*?function recSelectVacancy/)?.[0] || '';
const workspaceBlock =
  indexHtml.match(/id="rec-selected-panel"[\s\S]*?rec-pipeline-slot/)?.[0] || '';
const modalCssBlock = indexHtml.match(/\/\* ══════ MODALS ══════ \*\/[\s\S]*?\/\* ══════/)?.[0] || '';

console.log('\n=== Recruitment 1B.1 — base ===\n');

check(/view-dash-recruitment/.test(indexHtml), 'vista dash-recruitment');
check(/id="admin-rec-sections"[\s\S]*?data-rec-tab="vacancies"[\s\S]*?data-rec-tab="candidates"/.test(indexHtml) && !/rec-module-nav--inline/.test(indexHtml), 'Vacantes y Candidatos en el menú lateral');
check(/rec-tab-metrics/.test(indexHtml) && /rec-pane-metrics/.test(indexHtml), 'pestaña Métricas en reclutamiento');
check(/type="date" id="rec-form-opened"/.test(indexHtml), 'fecha apertura solo día');
check(/modal-rec-vacancy/.test(indexHtml) && /recSubmitVacancy/.test(indexHtml), 'modal crear/editar vacante');
check(/<span>Nueva vacante<\/span>/.test(indexHtml), 'CTA nueva vacante');

console.log('\n=== Recruitment 1B.2 / 1B.3 — workspace limpio ===\n');

check(/recKanbanLoad/.test(indexHtml) && /rec-kanban-board/.test(indexHtml), 'Kanban operativo en workspace');
check(!/rec-ws-pulse/.test(workspaceBlock), 'sin pulso KPI en workspace');
check(!/recRenderWorkspacePulse/.test(indexHtml), 'sin render KPI workspace');
check(/recUpdatePipelineHeader/.test(indexHtml) && /rec-pipeline-header/.test(workspaceBlock), 'header Pipeline compacto');
check(!/rec-ws-jd-body/.test(workspaceBlock), 'JD fuera del workspace');
check(!/rec-ws-notes-body/.test(workspaceBlock), 'notas fuera del workspace');

console.log('\n=== Recruitment 1B.3 — cards vs detalle ===\n');

check(/rec-vac-detail-btn/.test(carouselBlock), 'icono ver detalle en card');
check(/Ver detalle de vacante/.test(carouselBlock), 'aria-label detalle');
check(/stopPropagation/.test(indexHtml.match(/function recOpenVacancyDetail[\s\S]*?^}/m)?.[0] || ''), 'detalle no propaga click');
check(/recOpenVacancyDetail/.test(carouselBlock), 'icono abre detalle');
check(/recSelectVacancy/.test(carouselBlock), 'card selecciona vacante');
check(!/rec-vac-stats/.test(carouselBlock), 'cards sin métricas');
check(/agingTrafficLight/.test(carouselBlock) && /recVacCardAgingClass/.test(indexHtml), 'semáforo aplica clase a la tarjeta');
check(/recVacApplyAgingTint/.test(indexHtml), 'tinte de tarjeta se actualiza en vivo');
check(/rec-vac-card--aging-orange/.test(indexHtml) && /rec-vac-card--aging-red/.test(indexHtml), 'CSS semáforo naranja/rojo');
check(!/\.rec-vac-card--aging-green\{/.test(indexHtml), 'sin tinte verde de semáforo');
check(/detailVacancyId/.test(indexHtml), 'estado detalle independiente');
check(/modal-rec-vacancy-detail/.test(indexHtml), 'modal detalle de vacante');
check(/rec-detail-jd/.test(indexHtml) && /rec-detail-notes/.test(indexHtml), 'JD y notas en detalle');
check(/recEditFromDetail/.test(indexHtml), 'editar desde detalle reutiliza formulario');
check(
  /keepSelection=vacancyId\?st\.selectedId/.test(indexHtml.match(/function recSubmitVacancy[\s\S]*?^}/m)?.[0] || ''),
  'guardar edición mantiene selección operativa',
);

console.log('\n=== Recruitment 1B.3 — glass scoped ===\n');

check(/\.modal-overlay\.rec-modal-glass/.test(indexHtml), 'clase glass recruitment');
check(/modal-rec-vacancy" class="modal-overlay rec-modal-glass/.test(indexHtml), 'glass en modal vacante');
check(/modal-rec-vacancy-detail" class="modal-overlay rec-modal-glass/.test(indexHtml), 'glass en modal detalle');
check(/rec-modal-scroll/.test(indexHtml), 'scrollbar fina scoped');
check(!/backdrop-filter:blur\(14px\)/.test(modalCssBlock.replace(/\.rec-modal-glass[\s\S]*?\}/g, '')), 'modales globales sin glass');

console.log('\n=== Recruitment 1B.4 — fecha objetivo y archivos ===\n');

check(/targetCoverageDate/.test(vacancyService), 'targetCoverageDate en servicio');
check(/rec-form-target-coverage/.test(indexHtml), 'campo fecha objetivo formulario');
check(/rec-detail-target-coverage/.test(indexHtml), 'fecha objetivo en detalle');
check(/rec-vac-docs-list/.test(indexHtml), 'sección archivos');
check(/recVacDocsSubmit/.test(indexHtml), 'upload archivos vacante');
check(/rec-form-vac-docs-drop/.test(indexHtml) && /recFormVacDocsHandleFile/.test(indexHtml), 'upload archivos en formulario vacante');
check(/rec-vac-form-coverage-block/.test(indexHtml) && /Información principal/.test(indexHtml), 'formulario vacante premium por secciones');
check(!/modal-logo[\s\S]{0,80}modal-rec-vacancy/.test(indexHtml.match(/id="modal-rec-vacancy"[\s\S]*?id="modal-rec-vacancy-detail"/)?.[0]||''), 'sin logo MIND24 en modal vacante');
check(/Crear vacante/.test(indexHtml) && /Guardar cambios/.test(indexHtml), 'CTAs create/edit vacante');
const vacModalBlock = indexHtml.match(/id="modal-rec-vacancy"[\s\S]*?id="modal-rec-vacancy-detail"/)?.[0] || '';
check(/id="rec-vac-extract-drop"/.test(vacModalBlock) && /Arrastra aquí el archivo de tu vacante/.test(vacModalBlock), 'zona para precargar vacante dentro del modal');
check(
  /apiJson\('\/api\/org\/recruitment\/vacancies'/.test(indexHtml.match(/async function recSubmitVacancy[\s\S]*?\n\}/)?.[0] || ''),
  'guardar vacante sigue en el endpoint de creación',
);

console.log('\n=== Recruitment 1B.5 — tablero ejecutivo ===\n');

const detailModalBlock =
  indexHtml.match(/id="modal-rec-vacancy-detail"[\s\S]*?id="modal-evaluacion"/)?.[0] || '';
check(/rec-detail-edit-btn/.test(detailModalBlock), 'editar icono lápiz');
check(/rec-exec-kpis/.test(detailModalBlock), 'KPIs ejecutivos en detalle');
check(/rec-detail-jd-trigger/.test(detailModalBlock), 'JD acordeón');
check(/recDetailResetAccordions/.test(indexHtml), 'acordeones reset al abrir');
check(!/rec-detail-funnel/.test(detailModalBlock) && /rec-process-rail-count/.test(indexHtml), 'la distribución se integra en el recorrido de etapas');
check(/Proceso de selección/.test(detailModalBlock) && !/Resumen del pipeline/.test(detailModalBlock), 'la ficha muestra el proceso una sola vez');
check(/rec-stages-rail/.test(detailModalBlock) && /rec-process-rail/.test(detailModalBlock), 'rail horizontal de etapas');
check(/rec-exec-process-card/.test(detailModalBlock), 'tarjeta proceso de selección');
check(/rec-exec-body-grid/.test(detailModalBlock), 'layout ejecutivo dos columnas');
check(/rec-detail-notes-card/.test(detailModalBlock), 'notas internas premium');
check(/Etapas del proceso/.test(detailModalBlock), 'sección etapas del proceso');
check(/recStagesOpenEditor/.test(indexHtml), 'configurador abre editor');
check(/recStagesSave/.test(indexHtml) && /Guardar etapas/.test(detailModalBlock), 'guardar etapas PUT');
check(/recStagesMoveRow/.test(indexHtml), 'fallback mover arriba/abajo');
check(/recStageIsRequiredKey|REC_REQUIRED_STAGE_KEYS/.test(indexHtml), 'etapas obligatorias UI');
check(/recStagesSubmitNewStage/.test(indexHtml), 'crear stage custom desde UI');
check(/recStagesPickExisting/.test(indexHtml), 'agregar stage existente');
check(/recStagesCancelEditor/.test(indexHtml), 'cancelar editor');
check(/rec-stage-drag/.test(indexHtml), 'drag handle CSS');
check(/Información general/.test(detailModalBlock), 'bloque información general');

console.log('\n=== Recruitment 1D.2 — cartera candidatos ===\n');

check(/data-admin-rec-toggle[^>]*aria-controls="admin-rec-sections"/.test(indexHtml), 'Reclutamiento despliega sus secciones');
check(/recSwitchModuleTab/.test(indexHtml), 'switch módulo recruitment');
check(/id="rec-pane-candidates"[\s\S]*?id="rec-cand-new"[\s\S]*?id="rec-pane-agenda"/.test(indexHtml), 'CTA en el panel de candidatos');
check(/id="rec-cand-archived"/.test(indexHtml) && /Ver archivados/.test(indexHtml) && /aria-pressed/.test(indexHtml), 'botón archivados');
check(/recCandLoadList/.test(indexHtml), 'paginación cartera');
check(/modal-rec-candidate-detail/.test(indexHtml), 'modal ficha candidato');
check(/modal-rec-candidate-form/.test(indexHtml), 'modal nuevo candidato');
check(/check-duplicates/.test(indexHtml), 'preflight duplicados UI');
check(/Registrar persona distinta/.test(indexHtml), 'copy persona distinta');
check(/Usar candidato existente/.test(indexHtml), 'copy usar existente');
check(!/Crear de todos modos/.test(indexHtml), 'sin Crear de todos modos');
check(/CANDIDATE_DUPLICATE/.test(indexHtml), 'UI reconoce 409 CANDIDATE_DUPLICATE');
check(/recCandUploadCvFile/.test(indexHtml) && /rec-cand-form-cv-file/.test(indexHtml), 'upload CV UI ficha y alta');
check(/max-width:min\(980px/.test(indexHtml), 'modal detalle ejecutivo ancho');

console.log('\n=== Recruitment 1D.2.1 — flujo candidato/vacante ===\n');

check(/recCandAssignToVacancy/.test(indexHtml), 'asignar candidato a vacante UI');
check(/modal-rec-candidate-add-vacancy/.test(indexHtml), 'modal añadir a vacante');
check(/rec-cand-form-vacancy/.test(indexHtml), 'vacante opcional en alta');
check(/rec-cand-form-stage/.test(indexHtml), 'etapa inicial en alta');
check(/REC_CAND_PROFILE_OPTS/.test(indexHtml), 'catálogo profile UI');
check(/REC_CAND_SOURCE_OPTS/.test(indexHtml), 'catálogo source UI');
check(/Teléfono secundario/.test(indexHtml), 'whatsapp prioritario UX');
check(/rec-cand-form-profile2/.test(indexHtml) && !/Próximamente/.test(indexHtml.match(/rec-cand-form-profile2[\s\S]{0,200}/)?.[0]||''), 'profileSecondary habilitado');
check(/recCandSetOpErr/.test(indexHtml), 'mensaje fallo parcial vacante');
check(/Indica el WhatsApp del candidato/.test(indexHtml), 'UI exige WhatsApp');
check(/id="rec-cand-profile"/.test(indexHtml) && /rec-cand-ms-btn/.test(indexHtml) && !/select id="rec-cand-profile"/.test(indexHtml), 'filtro perfil multiselección');

console.log('\n=== Recruitment 1G.1 — dashboard Vacantes + Pipeline ===\n');

check(/id="rec-pane-vacancies"[\s\S]*?rec-vac-band-head[\s\S]*?id="rec-global-q"/.test(indexHtml) && !/rec-vac-local-q/.test(indexHtml), 'un solo buscador de vacantes junto a filtros');
check(/recVacCardIconSvg/.test(indexHtml) && /rec-vac-card-chip/.test(indexHtml), 'cards vacante compactas con iconos SVG');
check(/recCarouselScroll/.test(indexHtml) && /rec-carousel-range/.test(indexHtml), 'carrusel con rango y flechas');
check(/recKanbanToggleCol/.test(indexHtml) && /rec-kanban-col--collapsed/.test(indexHtml), 'columnas Kanban compactables');
check(/rec-kanban-col-title-group/.test(indexHtml) && /rec-kanban-col-collapse-btn/.test(indexHtml), 'stage title + count agrupados y control violeta');
check(/#view-dash-recruitment .rec-pipeline-slot/.test(indexHtml), 'Kanban flex viewport en Vacantes');
check(/rec-kanban-card-avatar/.test(indexHtml) && /recKanbanRelativeUpdated/.test(indexHtml), 'tarjetas Kanban premium');
check(/function recRenderFilters[\s\S]*count/.test(indexHtml), 'contadores en filtros de estado');
check(!/rec-vac-selected-badge/.test(indexHtml), 'sin badge Seleccionada en vacantes');
check(/rec-vac-card\.selected/.test(indexHtml) && /classList\.toggle\('selected'/.test(indexHtml), 'vacante activa por clase selected');
check(/function recKanbanStageIconSvg/.test(indexHtml), 'helper iconos etapa Kanban');
check(/rec-kanban-col-icon-compact/.test(indexHtml), 'columna colapsada con icono compacto');
check(!/rec-kanban-col-title-vertical/.test(indexHtml), 'sin texto vertical truncado en columnas');
check(/colTip=stageName\+' · '\+colApps\.length\+' candidatos'/.test(indexHtml), 'tooltip etapa colapsada con contador');
check(/CLIENT_INTERVIEW:/.test(indexHtml) && /recKanbanStageIconSvg\(stage\)/.test(indexHtml), 'mapping stage.key en Kanban');
check(/recVacHiredCheckSvg/.test(indexHtml) && /rec-vac-hired-badge/.test(indexHtml), 'indicador contratación en card vacante');
check(/applicationSummary\.hired/.test(indexHtml), 'badge usa applicationSummary.hired del listado');
check(/function recKanbanColSemanticMod/.test(indexHtml), 'modificadores semánticos Kanban por stage.key');
check(/rec-kanban-col--sem-finalist/.test(indexHtml) && /rec-kanban-col--sem-hired/.test(indexHtml) && /rec-kanban-col--sem-rejected/.test(indexHtml), 'CSS semántico FINALIST/HIRED/REJECTED');

console.log('\n=== Backend summary ===\n');

check(/applicationSummary/.test(vacancyService), 'applicationSummary en servicio');
check(/executiveSnapshot/.test(vacancyService), 'executiveSnapshot en GET vacante');
check(/rejected/.test(vacancyService), 'rejected en summary');

console.log('\n=== Regresiones ===\n');

function runRegression(script) {
  const r = spawnSync(process.execPath, [path.join('scripts', script)], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    console.error((r.stdout || '') + (r.stderr || ''));
    check(false, script);
  } else {
    check(true, script);
  }
}

runRegression('test-recruitment-backend.mjs');
runRegression('test-candidate-api-confidentiality.mjs');
runRegression('test-workforce-tasks-backend.mjs');

if (failed) {
  console.error(`\n✗ ${failed} fallo(s).\n`);
  process.exit(1);
}
console.log('\n✓ Recruitment vacancies frontend tests OK.\n');
