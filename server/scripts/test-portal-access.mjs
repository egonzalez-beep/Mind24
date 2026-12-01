import assert from 'node:assert/strict';
import express from 'express';
import session from 'express-session';
import bcrypt from 'bcryptjs';

process.env.DATABASE_URL ||= 'postgresql://127.0.0.1:1/mind24_test';
process.env.SESSION_SECRET ||= 'portal-access-test-secret';
process.env.ASPEN_PIONEER_ADMIN_EMAIL = 'aspen-owner@example.test';

const { prisma } = await import('../src/db/client.js');
const { default: authRoutes } = await import('../src/routes/auth.routes.js');
const { default: orgRoutes } = await import('../src/routes/org.routes.js');
const { default: superadminRoutes } = await import('../src/routes/superadmin.routes.js');
const { errorHandler } = await import('../src/middleware/error.middleware.js');

const password = 'local-test-password';
const passwordHash = await bcrypt.hash(password, 4);
const org = { id: 'org', credits: 99, empresaPortalEnabled: true, blocked: false, mindFitnessEnabled: false };
const roles = [
  ['aspen-owner@example.test', 'empresa_admin', org],
  ['admin@demo.mind24.com', 'empresa_admin', org],
  ['psychologist@example.test', 'psicologo', org],
  ['platform@example.test', 'master_admin', null],
];
const users = roles.map(([email, role, organization], i) => ({
  id: String(i), email, role, organization, organizationId: organization?.id ?? null, passwordHash,
}));
prisma.user.findUnique = async ({ where }) => users.find((user) => user.id === where.id || user.email === where.email);
prisma.user.findMany = async () => [];
prisma.organization.findUnique = async () => org;
prisma.$transaction = (run) => run({
  organization: {
    async findUnique() { return org; },
    async updateMany({ where, data }) {
      assert.equal(where.id, org.id);
      Object.assign(org, data);
      return { count: 1 };
    },
  },
});

const app = express();
app.use(express.json(), session({ secret: 'test-only-key', resave: false, saveUninitialized: false }));
app.use('/api/auth', authRoutes);
app.use('/api/org', orgRoutes);
app.use('/api/superadmin', superadminRoutes);
app.use(errorHandler);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function request(path, { method = 'GET', body, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(cookie && { cookie }) };
  const res = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

const login = (email, expectedRole) => request('/api/auth/login', { method: 'POST', body: { email, password, expectedRole } });
const aspenPath = '/api/org/aspen-admins';
const organizationPath = `/api/superadmin/organizations/${org.id}`;

try {
  const wrong = await login(users[2].email, 'empresa_admin');
  assert.equal(wrong.status, 403);
  assert.equal(wrong.cookie, undefined);
  assert.equal((await request(aspenPath)).status, 401);

  const pioneer = await login(users[0].email, 'empresa_admin');
  assert.equal(pioneer.body.user.aspenPioneer, true);
  assert.equal((await request(aspenPath, { cookie: pioneer.cookie })).status, 200);
  assert.equal((await request(aspenPath, { cookie: pioneer.cookie, method: 'POST', body: {} })).status, 400);

  const regular = await login(users[1].email, 'empresa_admin');
  assert.equal(regular.body.user.aspenPioneer, false);
  assert.equal(regular.body.user.mindFitnessEnabled, false);
  const psychologist = await login(users[2].email, 'psicologo');
  assert.equal(psychologist.body.user.role, 'psicologo');
  const platform = await login(users[3].email);
  for (const loginResponse of [regular, psychologist, platform]) {
    assert.equal((await request(aspenPath, { cookie: loginResponse.cookie })).status, 403);
    assert.equal((await request(aspenPath, { cookie: loginResponse.cookie, method: 'POST', body: {} })).status, 403);
  }

  const patch = { method: 'PATCH', body: { mindFitnessEnabled: true } };
  assert.equal((await request(organizationPath, { ...patch, cookie: regular.cookie })).status, 403);
  assert.equal((await request(organizationPath, { ...patch, cookie: platform.cookie })).status, 200);
  assert.equal((await request('/api/auth/me', { cookie: regular.cookie })).body.user.mindFitnessEnabled, true);
  assert.equal((await request('/api/auth/me', { cookie: psychologist.cookie })).body.user.mindFitnessEnabled, false);
  org.blocked = true;
  assert.equal((await request('/api/auth/me', { cookie: regular.cookie })).body.user.mindFitnessEnabled, false);
  assert.equal((await request('/api/auth/me', { cookie: psychologist.cookie })).status, 403);
  assert.equal((await request(aspenPath, { cookie: pioneer.cookie })).status, 403);
  console.log('Accesos: login por rol, cuenta exclusiva de Aspen y habilitación de Mind Fitness por empresa.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
