// Integration test for the attendance report endpoint (date range, employee filter, paging, CSV). Real database; run
// against a migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';
import { availabilityRoutes } from './availability.js';

const run = Date.now().toString(36);
let app: FastifyInstance;
let workspaceId: string;
const ids: Record<string, string> = {};

const report = (query: string, as = ids.admin) =>
  app.inject({ method: 'GET', url: `/api/availability/report/${workspaceId}?${query}`, headers: { 'x-test-user': as } });
const names = (rows: string[][]) => [...new Set(rows.map((r) => r[0]))];

before(async () => {
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  const room = { emit: () => {}, except: () => room };
  app.decorate('io', { to: () => room } as any);
  await app.register(availabilityRoutes, { prefix: '/api/availability' });

  // Display names sort as: Alice, Bob, Carol, Zed (the admin); the guest must never appear.
  const people = { alice: 'Alice', bob: 'Bob', carol: 'Carol', admin: 'Zed', guest: 'Gina', plain: 'Pat' };
  for (const [key, displayName] of Object.entries(people)) {
    ids[key] = (
      await prisma.user.create({
        data: { email: `${key}-${run}@report.example`, username: `${key}-${run}`, displayName: `${displayName} ${run}`, passwordHash: 'x' },
      })
    ).id;
  }
  workspaceId = (await prisma.workspace.create({ data: { name: 'Report', slug: `rep-${run}`, ownerId: ids.admin } })).id;
  const role = { alice: 'MEMBER', bob: 'MEMBER', carol: 'MEMBER', admin: 'ADMIN', guest: 'GUEST', plain: 'MEMBER' } as const;
  await prisma.workspaceMember.createMany({ data: Object.entries(role).map(([k, r]) => ({ workspaceId, userId: ids[k], role: r })) });
  // pat is a MEMBER too, so they show up in the sheet; they just can't open it.
  await prisma.userAvailability.create({
    data: {
      userId: ids.alice, date: '2026-11-02', isAvailable: false,
      availableTime: new Date('2026-11-02T04:00:00Z'), offTime: new Date('2026-11-02T13:00:00Z'), totalWorkingMinutes: 480,
    },
  });
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@report.example' } } });
  await prisma.$disconnect();
  await app.close();
});

describe('attendance report', () => {
  const range = 'from=2026-11-02&to=2026-11-03';

  it('pages through employees by name, never including guests', async () => {
    const p1 = (await report(`${range}&format=json&pageSize=2&page=1`)).json();
    const p3 = (await report(`${range}&format=json&pageSize=2&page=3`)).json();
    assert.equal(p1.totalEmployees, 5);
    assert.deepEqual(names(p1.rows), [`Alice ${run}`, `Bob ${run}`]);
    assert.deepEqual(names(p3.rows), [`Zed ${run}`]);
    assert.deepEqual(p1.header.slice(0, 3), ['Employee', 'Email', 'Date']);
  });

  it('covers only the chosen days', async () => {
    const { rows } = (await report(`${range}&format=json&userIds=${ids.alice}`)).json();
    assert.deepEqual(rows.map((r: string[]) => [r[2], r[8]]), [
      ['2026-11-02', 'Present'], ['2026-11-03', 'Absent'], ['TOTAL', 'Present 1, Absent 1'],
    ]);
  });

  it('narrows to chosen employees, ignoring guests and ids from elsewhere', async () => {
    const body = (await report(`${range}&format=json&userIds=${ids.bob},${ids.guest},not-a-member`)).json();
    assert.equal(body.totalEmployees, 1);
    assert.deepEqual(names(body.rows), [`Bob ${run}`]);
  });

  it('streams the whole selection as CSV', async () => {
    const res = await report(range);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-disposition'] as string, /2026-11-02_to_2026-11-03\.csv/);
    const lines = res.body.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(lines[0], 'Employee,Email,Date,Day,Check-in,Check-out,Break hours,Worked hours,Status');
    assert.equal(lines.filter((l) => l.includes(',TOTAL,')).length, 5);
    assert.ok(!res.body.includes('Gina'), 'guests are not on the sheet');
  });

  it('rejects bad ranges', async () => {
    assert.equal((await report('from=2026-11-03&to=2026-11-02')).statusCode, 400);
    assert.equal((await report('from=2025-01-01&to=2026-11-02')).statusCode, 400);
    assert.equal((await report('from=2026-02-30&to=2026-03-02')).statusCode, 400);
  });

  it('refuses people who cannot see team availability', async () => {
    assert.equal((await report(range, ids.plain)).statusCode, 403);
  });
});
