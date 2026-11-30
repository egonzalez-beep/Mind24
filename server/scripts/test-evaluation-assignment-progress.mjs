import assert from 'node:assert/strict';

process.env.DATABASE_URL ||= 'postgresql://127.0.0.1:1/mind24_test';
process.env.SESSION_SECRET ||= 'evaluation-assignment-progress-test-secret';

const { prisma } = await import('../src/db/client.js');
const { listAssignmentsForOrg } = await import('../src/services/assignment.service.js');
const { startAttempt, listMyAssignments } = await import('../src/services/attempt.service.js');
const { authenticateCandidateByAccess } = await import('../src/services/candidateAuth.service.js');
const { mind24ShortAssignmentCode } = await import('../src/utils/accessCode.js');

const user = {
  id: 'candidate-user', role: 'candidato', organizationId: 'org',
  organization: { empresaPortalEnabled: true }, candidateProfile: { id: 'candidate' },
};
const assignment = {
  id: 'assignment', status: 'pending', selectedModules: ['honestidad'], completedModules: [], attempts: [],
  assessmentDefinition: { config: { sections: [] } },
};
prisma.user.findUnique = async () => user;
prisma.candidate.findUnique = async () => user.candidateProfile;
prisma.assignment.findMany = async () => [structuredClone(assignment)];
prisma.assignment.findFirst = async () => structuredClone(assignment);
prisma.assignment.updateMany = async () => assert.fail('Acceder al lobby no debe escribir el estado.');
prisma.evaluationModule.findFirst = async () => null;
prisma.$transaction = (run) => run({
  assessmentAttempt: {
    async create({ data }) {
      assert.equal(data.assignmentId, assignment.id);
      const attempt = { ...data, id: 'attempt', startedAt: new Date() };
      assignment.attempts.push(attempt);
      return attempt;
    },
  },
  assignment: {
    async updateMany({ where, data }) {
      assert.deepEqual(where, { id: assignment.id, status: 'pending' });
      assert.equal(assignment.status, 'pending');
      assignment.status = data.status;
      return { count: 1 };
    },
  },
});

const openLobby = () => authenticateCandidateByAccess({
  email: 'candidate@example.test', accessCode: mind24ShortAssignmentCode(assignment.id),
});
const adminStatus = async () => (await listAssignmentsForOrg('org'))[0].status;

assert.equal((await openLobby()).assignments[0].status, 'pending');
assert.equal(assignment.status, 'pending');
assert.equal(await adminStatus(), 'pending');

assignment.status = 'in_progress';
assert.equal((await openLobby()).assignments[0].status, 'pending');
assert.equal(await adminStatus(), 'pending');
assert.equal((await listMyAssignments(user.id))[0].status, 'pending');

assignment.status = 'pending';
const first = await startAttempt(user.id, assignment.id, { moduleKey: 'honestidad' });
assert.equal(first.resumed, false);
assert.equal(assignment.status, 'in_progress');
assert.equal(await adminStatus(), 'in_progress');
assert.equal((await openLobby()).assignments[0].status, 'in_progress');

const second = await startAttempt(user.id, assignment.id, { moduleKey: 'honestidad' });
assert.equal(second.attemptId, first.attemptId);
assert.equal(second.resumed, true);
assert.equal(assignment.attempts.length, 1);

assignment.attempts = [];
assignment.completedModules = ['honestidad'];
assert.equal(await adminStatus(), 'in_progress');
assignment.status = 'completed';
assert.equal(await adminStatus(), 'completed');
assignment.status = 'archived';
assert.equal(await adminStatus(), 'archived');

console.log('Estado de evaluación: acceso, pendientes históricas, inicio, reanudación y estados finales OK.');
