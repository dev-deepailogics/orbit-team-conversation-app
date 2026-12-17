// Integration test for jumping to an old message (`until` on channel messages). Real database; run against a
// migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';
import { channelRoutes } from './channels.js';

const run = Date.now().toString(36);
let app: FastifyInstance;
let userId: string, workspaceId: string, channelId: string;
const ids: string[] = []; // oldest → newest

const page = async (query: string) =>
  (await app.inject({ method: 'GET', url: `/api/channels/${channelId}/messages?${query}`, headers: { 'x-test-user': userId } })).json();

before(async () => {
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  const room = { emit: () => {}, except: () => room };
  app.decorate('io', { to: () => room } as any);
  await app.register(channelRoutes, { prefix: '/api/channels' });

  userId = (await prisma.user.create({ data: { email: `j-${run}@jump.example`, username: `j-${run}`, displayName: 'Jumper', passwordHash: 'x' } })).id;
  workspaceId = (await prisma.workspace.create({ data: { name: 'Jump', slug: `jump-${run}`, ownerId: userId } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role: 'OWNER' } });
  channelId = (await prisma.channel.create({ data: { workspaceId, name: 'general', type: 'PUBLIC', createdById: userId } })).id;
  await prisma.channelMember.create({ data: { channelId, userId } });
  const t0 = Date.now() - 1_000_000;
  for (let i = 0; i < 120; i++) {
    ids.push((await prisma.message.create({ data: { channelId, userId, content: `m${i}`, createdAt: new Date(t0 + i * 1000) } })).id);
  }
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@jump.example' } } });
  await prisma.$disconnect();
  await app.close();
});

describe('jump to message', () => {
  it('loads back far enough to include the target, with context, still ending at the newest', async () => {
    // ids[50]: 70 messages from it to the newest, plus 10 older for context → ids[40..119].
    const body = await page(`limit=30&until=${ids[50]}`);
    assert.deepEqual(body.messages.map((m: any) => m.id), ids.slice(40));
    assert.equal(body.hasMore, true);
    // Paging older continues from the oldest loaded message.
    const older = await page(`limit=30&cursor=${body.nextCursor}`);
    assert.deepEqual(older.messages.map((m: any) => m.id), ids.slice(10, 40));
  });

  it('splits people from bots, and a jump lands on the tab the message is in', async () => {
    const bot = await prisma.botApp.create({ data: { name: 'Bot', botToken: `xoxb-${run}`, workspaceId, createdById: userId } });
    const botMsg = (await prisma.message.create({ data: { channelId, botAppId: bot.id, content: 'beep' } })).id;
    const people = await page('limit=30&from=people');
    assert.equal(people.from, 'people');
    assert.ok(!people.messages.some((m: any) => m.id === botMsg));
    const bots = await page('limit=30&from=bots');
    assert.deepEqual(bots.messages.map((m: any) => m.id), [botMsg]);
    const jump = await page(`limit=30&from=people&until=${botMsg}`);
    assert.equal(jump.from, 'bots');
    assert.deepEqual(jump.messages.map((m: any) => m.id), [botMsg]);
    // The Bots tab badge: bot messages since the member last looked at the tab, cleared by looking (on any device).
    await prisma.channelMember.updateMany({ where: { channelId, userId }, data: { botsReadAt: new Date(Date.now() - 60_000) } });
    assert.equal((await page('limit=30&from=people')).botsUnread, 1);
    await app.inject({ method: 'POST', url: `/api/channels/${channelId}/bots-read`, headers: { 'x-test-user': userId } });
    assert.equal((await page('limit=30&from=people')).botsUnread, 0);
    // "all" (bots shown in Messages too): everything, and a jump to a bot message stays there.
    assert.equal((await page(`limit=30&from=all&until=${botMsg}`)).from, 'all');
    assert.equal((await page('limit=30&from=all')).messages.at(-1).id, botMsg);
    // No `from` (older clients): everything, as before.
    assert.equal((await page('limit=30')).messages.at(-1).id, botMsg);
    await prisma.message.delete({ where: { id: botMsg } });
  });

  it('is a normal first page when the target is unknown or recent', async () => {
    assert.equal((await page('limit=30&until=nope')).messages.length, 30);
    assert.equal((await page(`limit=30&until=${ids[118]}`)).messages.length, 30);
  });
});
