// Who may change a project and its tickets. Real database; run against a migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';
import { projectRoutes } from './projects.js';

const run = Date.now().toString(36);
let app: FastifyInstance;
let workspaceId: string, projectId: string, columnId: string;
const ids: Record<string, string> = {};

const as = (who: string, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url: `/api/projects/${projectId}${url}`, payload, headers: { 'x-test-user': ids[who] } });

before(async () => {
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  const room = { emit: () => {}, except: () => room };
  app.decorate('io', { to: () => room } as any);
  await app.register(projectRoutes, { prefix: '/api/projects' });

  const roles: Record<string, string> = {
    owner: 'OWNER', creator: 'MEMBER', manager: 'MEMBER', assigned: 'MEMBER', other: 'MEMBER', outsider: '',
  };
  for (const key of Object.keys(roles)) {
    ids[key] = (await prisma.user.create({
      data: { email: `${key}-${run}@permtest.example`, username: `${key}-${run}`, displayName: `${key}-${run}`, passwordHash: 'x' },
    })).id;
  }
  workspaceId = (await prisma.workspace.create({ data: { name: 'Perms', slug: `perms-${run}`, ownerId: ids.owner } })).id;
  for (const [key, role] of Object.entries(roles)) {
    if (role) await prisma.workspaceMember.create({ data: { workspaceId, userId: ids[key], role: role as any } });
  }
  projectId = (await prisma.project.create({
    data: {
      workspaceId, name: 'P', createdById: ids.creator,
      selectedManagers: [{ uid: ids.manager, name: 'm' }],
      assignedEmployees: [{ uid: ids.assigned, name: 'a' }],
    },
  })).id;
  columnId = (await prisma.projectColumn.create({ data: { projectId, name: 'To do' } })).id;
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@permtest.example' } } });
  await prisma.$disconnect();
  await app.close();
});

describe('project settings and deletion', () => {
  it('refuse a member who is not involved in the project', async () => {
    assert.equal((await as('other', 'PUT', '', { description: 'x' })).statusCode, 403);
    assert.equal((await as('other', 'DELETE', '')).statusCode, 403);
    assert.equal((await as('other', 'POST', '/columns', { name: 'New' })).statusCode, 403);
  });
  it('refuse an assigned employee, who may work tickets but not reconfigure the project', async () => {
    assert.equal((await as('assigned', 'PUT', '', { description: 'x' })).statusCode, 403);
    assert.equal((await as('assigned', 'DELETE', `/columns/${columnId}`)).statusCode, 403);
  });
  it('allow the creator, a selected manager and a workspace owner', async () => {
    for (const who of ['creator', 'manager', 'owner']) {
      assert.equal((await as(who, 'PUT', '', { description: who })).statusCode, 200, who);
    }
  });
});

describe('tickets', () => {
  it('let any workspace member add a ticket, and edit or delete their own, but not anyone else\'s', async () => {
    const created = await as('other', 'POST', '/tickets', { columnId, title: 'from chat' });
    assert.equal(created.statusCode, 201, created.body);
    const own = created.json().id;
    const theirs = (await as('creator', 'POST', '/tickets', { columnId, title: 'not yours' })).json().id;
    assert.equal((await as('other', 'PUT', `/tickets/${theirs}`, { title: 'hijacked' })).statusCode, 403);
    assert.equal((await as('other', 'DELETE', `/tickets/${theirs}`)).statusCode, 403);
    assert.equal((await as('other', 'PUT', `/tickets/${own}`, { title: 'still mine' })).statusCode, 200);
    assert.equal((await as('other', 'DELETE', `/tickets/${own}`)).statusCode, 200);
  });
  it('let an assigned employee create and edit tickets, but not delete one they did not create', async () => {
    const created = await as('assigned', 'POST', '/tickets', { columnId, title: 'mine' });
    assert.equal(created.statusCode, 201, created.body);
    const mine = created.json().id;
    assert.equal((await as('assigned', 'PUT', `/tickets/${mine}`, { title: 'mine 2' })).statusCode, 200);
    const other = (await as('creator', 'POST', '/tickets', { columnId, title: 'theirs' })).json().id;
    assert.equal((await as('assigned', 'DELETE', `/tickets/${other}`)).statusCode, 403);
    assert.equal((await as('assigned', 'DELETE', `/tickets/${mine}`)).statusCode, 200);
    assert.equal((await as('manager', 'DELETE', `/tickets/${other}`)).statusCode, 200);
  });
});
