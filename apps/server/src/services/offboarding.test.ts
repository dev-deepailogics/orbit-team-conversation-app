// Integration test for offboarding. Real database; run against a migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';
import { channelRoutes } from '../routes/channels.js';
import { workspaceRoutes } from '../routes/workspaces.js';
import { OffboardingError, offboardUser, reactivateUser, reconcileInactiveUsers, removeFromWorkspace } from './offboarding.js';

const run = Date.now().toString(36);
const domain = '@offboard.example';
let app: FastifyInstance;
let owner: string, admin: string, leaver: string, peer: string;
let ws1: string, ws2: string, general: string, secret: string, dm: string, projectId: string, openCol: string, doneCol: string;
let openTicket: string, doneTicket: string;

const mkUser = (n: string) =>
  prisma.user.create({ data: { email: `${n}-${run}${domain}`, username: `${n}-${run}`, displayName: n, passwordHash: 'x' } }).then((u) => u.id);
const memberOf = (workspaceId: string, userId: string) => prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
const ctx = { actorId: null };

before(async () => {
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  const room = { emit: () => {}, except: () => room };
  app.decorate('io', { to: () => room } as any);
  await app.register(channelRoutes, { prefix: '/api/channels' });
  await app.register(workspaceRoutes, { prefix: '/api/workspaces' });

  [owner, admin, leaver, peer] = await Promise.all(['owner', 'admin', 'leaver', 'peer'].map(mkUser));
  ws1 = (await prisma.workspace.create({ data: { name: 'One', slug: `off1-${run}`, ownerId: owner } })).id;
  ws2 = (await prisma.workspace.create({ data: { name: 'Two', slug: `off2-${run}`, ownerId: leaver } })).id;
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: ws1, userId: owner, role: 'OWNER' },
      { workspaceId: ws1, userId: admin, role: 'ADMIN' },
      { workspaceId: ws1, userId: leaver, role: 'MEMBER' },
      { workspaceId: ws1, userId: peer, role: 'MEMBER' },
      { workspaceId: ws2, userId: leaver, role: 'OWNER' },
      { workspaceId: ws2, userId: peer, role: 'MEMBER' },
      { workspaceId: ws2, userId: admin, role: 'ADMIN' },
    ],
  });
  const ch = (type: 'PUBLIC' | 'PRIVATE' | 'DIRECT', name: string) =>
    prisma.channel.create({ data: { workspaceId: ws1, name, type, createdById: owner } }).then((c) => c.id);
  [general, secret, dm] = await Promise.all([ch('PUBLIC', 'general'), ch('PRIVATE', 'secret'), ch('DIRECT', `dm-${run}`)]);
  await prisma.channelMember.createMany({
    data: [
      { channelId: general, userId: leaver }, { channelId: general, userId: peer },
      { channelId: secret, userId: leaver }, { channelId: secret, userId: owner },
      { channelId: dm, userId: leaver }, { channelId: dm, userId: peer },
    ],
  });
  const group = await prisma.userGroup.create({ data: { workspaceId: ws1, name: 'Devs', handle: `devs-${run}`, createdById: owner } });
  await prisma.userGroupMember.create({ data: { groupId: group.id, userId: leaver } });

  projectId = (
    await prisma.project.create({
      data: { workspaceId: ws1, name: 'P', createdById: owner, assignedEmployees: [{ uid: leaver }, { uid: peer }] },
    })
  ).id;
  await prisma.projectMemberRole.create({ data: { projectId, userId: leaver, role: 'DEVELOPER' } });
  openCol = (await prisma.projectColumn.create({ data: { projectId, name: 'Todo', category: 'TODO', orderIndex: 0 } })).id;
  doneCol = (await prisma.projectColumn.create({ data: { projectId, name: 'Done', category: 'DONE', orderIndex: 1 } })).id;
  const ticket = (columnId: string) =>
    prisma.ticket
      .create({
        data: {
          projectId, columnId, title: 't', createdById: owner, assigneeId: leaver,
          assignees: [{ uid: leaver }, { uid: peer }], watchers: [leaver, peer],
        },
      })
      .then((t) => t.id);
  [openTicket, doneTicket] = await Promise.all([ticket(openCol), ticket(doneCol)]);
  await prisma.botApp.create({ data: { workspaceId: ws1, name: 'b', botToken: `tok-${run}`, createdById: leaver } });
  await prisma.webhook.create({ data: { workspaceId: ws1, channelId: general, name: 'w', createdById: leaver } });
  await prisma.pushSubscription.create({ data: { userId: leaver, endpoint: `https://push.example/${run}`, p256dh: 'a', auth: 'b' } });
  await prisma.deviceToken.create({ data: { userId: leaver, token: `dev-${run}`, platform: 'ios' } });
  await prisma.mailAccount.create({ data: { userId: leaver, email: `m-${run}${domain}`, encryptedCredentials: 'secret' } });
  await prisma.userAvailability.create({ data: { userId: leaver, date: '2026-01-01' } });
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [ws1, ws2] } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: domain } } });
  await prisma.$disconnect();
  await app.close();
});

describe('removeFromWorkspace', () => {
  it('refuses to remove the owner', async () => {
    await assert.rejects(removeFromWorkspace(owner, ws1, ctx), (e: Error) => e instanceof OffboardingError);
    assert.ok(await memberOf(ws1, owner));
  });

  it('removes someone from that workspace only, with everything tied to it, and is repeatable', async () => {
    for (let i = 0; i < 2; i++) await removeFromWorkspace(leaver, ws1, ctx);
    assert.equal(await memberOf(ws1, leaver), null);
    assert.ok(await memberOf(ws2, leaver), 'other workspaces are untouched');
    assert.equal(await prisma.channelMember.count({ where: { userId: leaver, channelId: { in: [general, secret] } } }), 0);
    assert.equal(await prisma.channelMember.count({ where: { userId: leaver, channelId: dm } }), 1, 'the 1:1 DM history stays');
    assert.equal(await prisma.userGroupMember.count({ where: { userId: leaver } }), 0);
    assert.equal(await prisma.projectMemberRole.count({ where: { userId: leaver } }), 0);

    const open = await prisma.ticket.findUniqueOrThrow({ where: { id: openTicket } });
    assert.equal(open.assigneeId, null);
    assert.deepEqual(open.assignees, [{ uid: peer }]);
    assert.deepEqual(open.watchers, [peer]);
    const done = await prisma.ticket.findUniqueOrThrow({ where: { id: doneTicket } });
    assert.equal(done.assigneeId, leaver, 'finished work keeps its assignee as history');
    assert.deepEqual((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).assignedEmployees, [{ uid: peer }]);

    assert.equal((await prisma.botApp.findFirstOrThrow({ where: { botToken: `tok-${run}` } })).isActive, false);
    assert.equal((await prisma.webhook.findFirstOrThrow({ where: { workspaceId: ws1 } })).createdById, owner);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: leaver } })).disabled, false, 'the account itself is untouched');
  });
});

describe('direct messages with someone who left', () => {
  const as = (user: string) => ({ 'x-test-user': user });

  it('vanish for the person who stayed: not listed, not reachable, not writable', async () => {
    const list = await app.inject({ method: 'GET', url: `/api/workspaces/${ws1}`, headers: as(peer) });
    assert.equal(list.statusCode, 200);
    assert.ok(!list.json().channels.some((c: any) => c.id === dm), 'the DM is not in the channel list');
    assert.ok(list.json().channels.some((c: any) => c.id === general), 'other channels are');

    assert.equal((await app.inject({ method: 'GET', url: `/api/channels/${dm}`, headers: as(peer) })).statusCode, 404);
    const send = await app.inject({ method: 'POST', url: `/api/channels/${dm}/messages`, payload: { content: 'hello' }, headers: as(peer) });
    assert.equal(send.statusCode, 404);
  });

  it('nobody can remove themselves from a workspace', async () => {
    const res = await app.inject({ method: 'DELETE', url: `/api/workspaces/${ws1}/members/${admin}`, headers: as(admin) });
    assert.equal(res.statusCode, 400);
    assert.ok(await memberOf(ws1, admin));
  });
});

describe('offboardUser', () => {
  it('hands owned workspaces to the best remaining member and removes the person everywhere', async () => {
    const result = await offboardUser(leaver, ctx);
    assert.deepEqual(result.transferredWorkspaceIds, [ws2]);
    assert.deepEqual(result.orphanedWorkspaceIds, []);

    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: ws2 } });
    assert.equal(ws.ownerId, admin, 'admins are preferred over plain members');
    assert.equal((await memberOf(ws2, admin))?.role, 'OWNER');
    assert.equal(await prisma.workspaceMember.count({ where: { userId: leaver } }), 0);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: leaver } });
    assert.equal(user.disabled, true);
    assert.equal(user.isActive, false);
    assert.equal(await prisma.pushSubscription.count({ where: { userId: leaver } }), 0);
    assert.equal(await prisma.deviceToken.count({ where: { userId: leaver } }), 0);
    const mail = await prisma.mailAccount.findFirstOrThrow({ where: { userId: leaver } });
    assert.equal(mail.status, 'DISABLED');
    assert.equal(mail.encryptedCredentials, '');
    const checkIn = await prisma.userAvailability.findFirstOrThrow({ where: { userId: leaver } });
    assert.equal(checkIn.isAvailable, false);
    assert.ok(checkIn.offTime);
  });

  it('is safe to run again', async () => {
    const again = await offboardUser(leaver, ctx);
    assert.deepEqual(again.workspaceIds, []);
    assert.deepEqual(again.transferredWorkspaceIds, []);
  });

  it('rejects an unknown user, and a new owner who is not an active member', async () => {
    await assert.rejects(offboardUser('00000000-0000-0000-0000-000000000000', ctx), (e: OffboardingError) => e.status === 404);
    await assert.rejects(offboardUser(owner, ctx, { transferOwnershipTo: leaver }), (e: Error) => e instanceof OffboardingError);
    // nothing changed: the failed attempt rolled back as one unit
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: owner } })).disabled, false);
    assert.ok(await memberOf(ws1, owner));
  });

  it('leaves a workspace with nobody to take over owned by them, rather than failing', async () => {
    const solo = await prisma.workspace.create({ data: { name: 'Solo', slug: `solo-${run}`, ownerId: peer } });
    await prisma.workspaceMember.create({ data: { workspaceId: solo.id, userId: peer, role: 'OWNER' } });
    const loner = await mkUser('loner');
    await prisma.workspaceMember.create({ data: { workspaceId: solo.id, userId: loner, role: 'GUEST' } });
    const result = await offboardUser(peer, ctx);
    assert.ok(result.orphanedWorkspaceIds.includes(solo.id));
    assert.equal(await memberOf(solo.id, peer), null);
    await prisma.workspace.delete({ where: { id: solo.id } });
  });

  it('can be undone for login only: reactivating does not put them back anywhere', async () => {
    const user = await reactivateUser(leaver, ctx);
    assert.equal(user.disabled, false);
    assert.equal(user.isActive, true);
    assert.equal(await prisma.workspaceMember.count({ where: { userId: leaver } }), 0);
  });
});

describe('manual clean-up of accounts disabled before offboarding existed', () => {
  it('are removed everywhere when the clean-up is run, and active people are left alone', async () => {
    const ws = await prisma.workspace.create({ data: { name: 'Recon', slug: `recon-${run}`, ownerId: owner } });
    const gone = await mkUser('gone');
    const stays = await mkUser('stays');
    await prisma.workspaceMember.createMany({
      data: [
        { workspaceId: ws.id, userId: owner, role: 'OWNER' },
        { workspaceId: ws.id, userId: gone, role: 'MEMBER' },
        { workspaceId: ws.id, userId: stays, role: 'MEMBER' },
      ],
    });
    const ch = await prisma.channel.create({ data: { workspaceId: ws.id, name: 'c', type: 'PUBLIC', createdById: owner } });
    await prisma.channelMember.createMany({ data: [{ channelId: ch.id, userId: gone }, { channelId: ch.id, userId: stays }] });

    // An account flagged inactive before offboarding existed.
    await prisma.user.update({ where: { id: gone }, data: { isActive: false } });
    await reconcileInactiveUsers();

    assert.equal(await memberOf(ws.id, gone), null);
    assert.equal(await prisma.channelMember.count({ where: { userId: gone } }), 0);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: gone } });
    assert.equal(user.disabled, true, 'login is blocked too');
    assert.ok(await memberOf(ws.id, stays));
    assert.equal(await prisma.channelMember.count({ where: { userId: stays } }), 1);

    assert.equal(await reconcileInactiveUsers(), 0, 'nothing left to do on the next pass');
    await prisma.workspace.delete({ where: { id: ws.id } });
  });
});
