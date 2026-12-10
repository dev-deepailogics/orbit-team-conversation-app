// Integration test for the Reports page endpoints: who sees which report, self-scoped reports for members, every
// report end to end, and CSV export. Real database; run against a migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';
import { reportRoutes } from './reports.js';

const run = Date.now().toString(36);
let app: FastifyInstance;
let workspaceId: string;
const ids: Record<string, string> = {};
// A fixed past range, so the report views this test itself logs (dated today) never show up in it.
const range = 'from=2026-11-02&to=2026-11-03';
const AUDIT_EVENTS = 1001; // more than one export batch (1000)

const get = (path: string, as: string) =>
  app.inject({ method: 'GET', url: `/api/reports/${workspaceId}${path}`, headers: { 'x-test-user': as } });
const json = async (key: string, as: string, extra = '') => (await get(`/${key}?${range}&format=json${extra}`, as)).json();

before(async () => {
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  const room = { emit: () => {}, except: () => room };
  app.decorate('io', { to: () => room } as any);
  await app.register(reportRoutes, { prefix: '/api/reports' });

  // Names sort as: Ada (admin), Ben (member), Gil (guest), Hal (hr), Mia (manager); the outsider isn't in the workspace.
  // Cal has left the workspace but still has an old ticket assigned.
  const people = { admin: 'Ada', member: 'Ben', guest: 'Gil', hr: 'Hal', manager: 'Mia', outsider: 'Out', former: 'Cal' };
  for (const [key, name] of Object.entries(people)) {
    ids[key] = (
      await prisma.user.create({
        data: { email: `${key}-${run}@reports.example`, username: `${key}-${run}`, displayName: `${name} ${run}`, passwordHash: 'x' },
      })
    ).id;
  }
  workspaceId = (await prisma.workspace.create({ data: { name: 'Reports', slug: `rpt-${run}`, ownerId: ids.admin } })).id;
  const roles = { admin: 'ADMIN', member: 'MEMBER', guest: 'GUEST', hr: 'HR', manager: 'MANAGER' } as const;
  await prisma.workspaceMember.createMany({ data: Object.entries(roles).map(([k, role]) => ({ workspaceId, userId: ids[k], role })) });

  // Ben checks in on Mon 2 Nov 09:00–18:00 PKT with a 30-minute lunch, and is absent on Tue 3 Nov.
  const day = await prisma.userAvailability.create({
    data: {
      userId: ids.member, date: '2026-11-02', isAvailable: false,
      availableTime: new Date('2026-11-02T04:00:00Z'), offTime: new Date('2026-11-02T13:00:00Z'), totalWorkingMinutes: 510,
    },
  });
  await prisma.availabilityBreak.create({
    data: { availabilityId: day.id, breakReason: 'Lunch', breakStartTime: new Date('2026-11-02T08:00:00Z'), breakDurationMinutes: 30 },
  });

  // One project: two tickets created in range (one open and overdue, one done), one created long before.
  const project = await prisma.project.create({
    data: {
      workspaceId, name: `Site ${run}`, createdById: ids.admin,
      columns: { create: [{ name: 'Todo', orderIndex: 0 }, { name: 'Done', orderIndex: 1 }] },
    },
    include: { columns: true },
  });
  const col = (name: string) => project.columns.find((c) => c.name === name)!.id;
  const ticket = (title: string, columnId: string, createdAt: string, extra = {}) =>
    prisma.ticket.create({
      data: { projectId: project.id, columnId, title, createdById: ids.admin, assigneeId: ids.member, createdAt: new Date(createdAt), ...extra },
    });
  await ticket('Fix login', col('Todo'), '2026-11-02T06:00:00Z', { priority: 'URGENT', type: 'BUG', dueDate: new Date('2026-11-03T00:00:00Z'), storyPoints: 3 });
  await ticket('Ship page', col('Done'), '2026-11-03T06:00:00Z', { storyPoints: 5 });
  await ticket('Old task', col('Todo'), '2026-10-01T06:00:00Z');
  // A second project whose only ticket is outside the range.
  const oldProject = await prisma.project.create({
    data: { workspaceId, name: `Old ${run}`, createdById: ids.admin, columns: { create: [{ name: 'Todo', orderIndex: 0 }] } },
    include: { columns: true },
  });
  await prisma.ticket.create({
    data: {
      projectId: oldProject.id, columnId: oldProject.columns[0].id, title: 'Ancient', createdById: ids.admin,
      assigneeId: ids.former, createdAt: new Date('2026-09-01T06:00:00Z'),
    },
  });

  // Audit events: one by the manager, the rest by the admin, all on 2 Nov.
  await prisma.auditLog.createMany({
    data: Array.from({ length: AUDIT_EVENTS }, (_, i) => ({
      workspaceId, action: 'test.event', outcome: 'success',
      actorId: i === 0 ? ids.manager : ids.admin,
      createdAt: new Date(Date.UTC(2026, 10, 2, 5, 0, 0, i)),
    })),
  });
});

after(async () => {
  await prisma.auditLog.deleteMany({ where: { workspaceId } });
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@reports.example' } } });
  await prisma.$disconnect();
  await app.close();
});

describe('who sees which report', () => {
  const list = async (as: string) =>
    (await get('', as)).json().flatMap((m: { key: string; reports: { key: string; scope: string }[] }) =>
      m.reports.map((r) => `${m.key}/${r.key}:${r.scope}`),
    );

  it('follows the workspace permissions', async () => {
    const attendance = (scope: string) =>
      [`attendance/attendance:${scope}`, `attendance/attendance-summary:${scope}`, `attendance/breaks:${scope}`];
    assert.deepEqual(await list(ids.admin), [...attendance('team'), 'projects/projects:team', 'security/audit:team']);
    assert.deepEqual(await list(ids.manager), [...attendance('team'), 'projects/projects:team']);
    assert.deepEqual(await list(ids.hr), attendance('team'));
    assert.deepEqual(await list(ids.member), attendance('self'));
    assert.deepEqual(await list(ids.guest), []);
    assert.equal((await get('', ids.outsider)).statusCode, 403);
  });

  it('refuses reports outside your role', async () => {
    assert.equal((await get(`/projects?${range}`, ids.hr)).statusCode, 403);
    assert.equal((await get(`/audit?${range}`, ids.manager)).statusCode, 403);
    assert.equal((await get(`/attendance?${range}`, ids.guest)).statusCode, 403);
    assert.equal((await get(`/nope?${range}`, ids.admin)).statusCode, 404);
  });

  it("only ever shows members their own records, whatever they ask for", async () => {
    const body = await json('attendance', ids.member, `&userIds=${ids.admin},${ids.hr}`);
    assert.equal(body.scope, 'self');
    assert.equal(body.total, 1);
    assert.deepEqual([...new Set(body.rows.map((r: string[]) => r[0]))], [`Ben ${run}`]);
  });

  it('rejects bad ranges', async () => {
    assert.equal((await get('/attendance?from=2026-11-03&to=2026-11-02', ids.admin)).statusCode, 400);
    assert.equal((await get('/attendance?from=2025-01-01&to=2026-11-02', ids.admin)).statusCode, 400);
  });
});

describe('reports', () => {
  it('attendance sheet: employees (never guests) page by name', async () => {
    const body = await json('attendance', ids.admin);
    assert.equal(body.total, 4); // Ada, Ben, Hal, Mia
    const ben = body.rows.filter((r: string[]) => r[0] === `Ben ${run}`).map((r: string[]) => [r[2], r[8]]);
    assert.deepEqual(ben, [['2026-11-02', 'Present'], ['2026-11-03', 'Absent'], ['TOTAL', 'Present 1, Absent 1']]);
    assert.ok(!body.rows.some((r: string[]) => r[0].startsWith('Gil')));
  });

  it('attendance summary', async () => {
    const { rows } = await json('attendance-summary', ids.admin, `&userIds=${ids.member}`);
    assert.deepEqual(rows, [[`Ben ${run}`, `member-${run}@reports.example`, 2, 1, 1, '50%', '09:00', '18:00', '8.50', '8.50', '0.50']]);
  });

  it('breaks, summed in the database', async () => {
    const { rows } = await json('breaks', ids.hr, `&userIds=${ids.member}`);
    assert.deepEqual(rows.map((r: unknown[]) => r.slice(2)), [['Lunch', 1, 30, 30, 30], ['TOTAL', 1, 30, 30, 30]]);
  });

  it('projects: only tickets created in the range, done by column, overdue only when open', async () => {
    const { rows, total } = await json('projects', ids.manager);
    assert.equal(total, 1);
    assert.deepEqual(rows, [
      [`Site ${run}`, `Ben ${run}`, 2, 1, 1, 1, 1, 1, 8],
      [`Site ${run}`, 'TOTAL', 2, 1, 1, 1, 1, 1, 8],
    ]);
  });

  it('projects: narrowed to chosen projects, with the project list for the picker', async () => {
    const options = (await get('/projects/options', ids.manager)).json();
    assert.deepEqual(options.map((o: { name: string }) => o.name), [`Old ${run}`, `Site ${run}`]);
    const site = options.find((o: { name: string }) => o.name === `Site ${run}`).id;
    const old = options.find((o: { name: string }) => o.name === `Old ${run}`).id;
    assert.equal((await json('projects', ids.manager, `&projectIds=${site}`)).total, 1);
    // A project with no tickets created in the range has nothing to report.
    assert.equal((await json('projects', ids.manager, `&projectIds=${old}`)).total, 0);
    assert.equal((await get('/projects/options', ids.hr)).statusCode, 403);
    // The assignee picker follows the chosen projects and dates.
    const people = async (q: string) => (await get(`/projects/people?${q}`, ids.manager)).json().map((p: { name: string }) => p.name);
    assert.deepEqual(await people(`${range}&projectIds=${site}`), [`Ben ${run}`]);
    assert.deepEqual(await people(`${range}&projectIds=${old}`), []);
    assert.deepEqual(await people(`from=2026-09-01&to=2026-09-30&projectIds=${old}`), [`Cal ${run}`]);
    assert.equal((await get(`/attendance/people?${range}`, ids.admin)).statusCode, 404);
    assert.equal((await get('/attendance/options', ids.admin)).statusCode, 404);
  });

  it('audit log: newest first, filterable by actor', async () => {
    const all = await json('audit', ids.admin);
    assert.equal(all.total, AUDIT_EVENTS);
    assert.equal(all.rows.length, 50);
    assert.equal(all.rows[0][1], `Ada ${run}`);
    const byManager = await json('audit', ids.admin, `&userIds=${ids.manager}`);
    assert.equal(byManager.total, 1);
    assert.equal(byManager.rows[0][1], `Mia ${run}`);
  });

  it('exports the whole audit log as CSV across batches, in order, without repeats', async () => {
    const res = await get(`/audit?${range}`, ids.admin);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-disposition'] as string, /audit-rpt-.*-2026-11-02_to_2026-11-03\.csv/);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(lines[0], 'Time (PKT),Actor,Action,Outcome,Target,IP,Details');
    assert.equal(lines.length - 1, AUDIT_EVENTS);
    assert.ok(lines.at(-1)!.includes(`Mia ${run}`), 'the oldest event (the manager’s) comes last');
  });

  it('exports an employee report as CSV', async () => {
    const res = await get(`/attendance-summary?${range}`, ids.admin);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(lines.length - 1, 4);
  });
});
