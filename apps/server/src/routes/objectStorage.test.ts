// Integration test for per-workspace object storage: who may connect/disconnect, input checks, and that the stored keys
// never leave the server. Real database. The status check asks MEGA S4 whether a bucket is reachable (with made-up keys
// here, so it answers "not reachable"); nothing else leaves the machine.
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';

const run = Date.now().toString(36);
let app: FastifyInstance;
let owner: string, member: string, stranger: string;
let plainWs: string, ownWs: string;
let sealedKeys: string;

const as = (userId: string) => ({ 'x-test-user': userId });

before(async () => {
  delete process.env.S3_BUCKET; // no shared bucket in this test
  const { initSecretBox, seal } = await import('../services/secretBox.js');
  initSecretBox('test-jwt-secret'.repeat(4));
  sealedKeys = seal({ accessKeyId: 'AKIATESTKEY00001234', secretAccessKey: 'super-secret-test-value' });

  const { objectStorageRoutes } = await import('./objectStorage.js');
  const { workspaceRoutes } = await import('./workspaces.js');
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  await app.register(objectStorageRoutes, { prefix: '/api/storage' });
  await app.register(workspaceRoutes, { prefix: '/api/workspaces' });

  const mk = (n: string) =>
    prisma.user.create({ data: { email: `${n}-${run}@os.example`, username: `${n}-${run}`, displayName: n, passwordHash: 'x' } });
  [owner, member, stranger] = (await Promise.all([mk('owner'), mk('member'), mk('stranger')])).map((u) => u.id);
  const ws = (slug: string) => prisma.workspace.create({ data: { name: 'OS', slug: `${slug}-${run}`, ownerId: owner } }).then((w) => w.id);
  [plainWs, ownWs] = await Promise.all([ws('plain'), ws('own')]);
  await prisma.workspaceMember.createMany({
    data: [plainWs, ownWs].flatMap((workspaceId) => [
      { workspaceId, userId: owner, role: 'OWNER' as const },
      { workspaceId, userId: member, role: 'MEMBER' as const },
    ]),
  });
  // Connected the way /api/storage/connect stores it, next to an ordinary setting.
  await prisma.workspace.update({
    where: { id: ownWs },
    data: {
      settings: {
        defaultTheme: 'dark',
        objectStorage: { region: 'eu-central-1', bucket: 'team-files', keyHint: '…1234', credentials: sealedKeys, updatedAt: new Date().toISOString() },
      },
    },
  });
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [plainWs, ownWs] } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@os.example' } } });
  await prisma.$disconnect();
  await app.close();
});

describe('storage status and permissions', () => {
  it('a workspace with nothing configured stores files on the server; only owners/admins may manage', async () => {
    const asMember = await app.inject({ url: `/api/storage/status?workspaceId=${plainWs}`, headers: as(member) });
    assert.equal(asMember.statusCode, 200);
    assert.deepEqual(asMember.json(), { provider: 'LOCAL', canManage: false });
    const asOwner = await app.inject({ url: `/api/storage/status?workspaceId=${plainWs}`, headers: as(owner) });
    assert.equal(asOwner.json().canManage, true);
  });

  it('outsiders cannot see it', async () => {
    const res = await app.inject({ url: `/api/storage/status?workspaceId=${ownWs}`, headers: as(stranger) });
    assert.equal(res.statusCode, 403);
  });

  it('members cannot connect or disconnect', async () => {
    const connect = await app.inject({
      method: 'POST',
      url: '/api/storage/connect',
      headers: as(member),
      payload: { workspaceId: plainWs, region: 'eu-central-1', bucket: 'orbit', accessKeyId: 'AKIA0000000000000000', secretAccessKey: 'x'.repeat(40) },
    });
    assert.equal(connect.statusCode, 403);
    const disconnect = await app.inject({ method: 'DELETE', url: `/api/storage/disconnect?workspaceId=${ownWs}`, headers: as(member) });
    assert.equal(disconnect.statusCode, 403);
  });

  it('refuses bad input before anything reaches MEGA S4, including any endpoint other than a MEGA S4 region', async () => {
    const base = { workspaceId: plainWs, region: 'eu-central-1', bucket: 'orbit', accessKeyId: 'AKIA0000000000000000', secretAccessKey: 'x'.repeat(40) };
    for (const bad of [
      { region: 'http://169.254.169.254' },
      { region: 'us-east-1' },
      { bucket: 'Bad_Bucket!' },
      { bucket: 'ab' },
      { accessKeyId: 'short' },
      { secretAccessKey: '' },
    ]) {
      const res = await app.inject({ method: 'POST', url: '/api/storage/connect', headers: as(owner), payload: { ...base, ...bad } });
      assert.equal(res.statusCode, 400, JSON.stringify(bad));
    }
  });
});

describe('the stored keys stay on the server', () => {
  it('status names the bucket and region, never the keys', async () => {
    const res = await app.inject({ url: `/api/storage/status?workspaceId=${ownWs}`, headers: as(member) });
    const body = res.json();
    assert.equal(body.provider, 'OWN');
    assert.equal(body.bucket, 'team-files');
    assert.equal(body.regionLabel, 'Amsterdam');
    assert.equal(body.keyHint, '…1234');
    assert.ok(!res.body.includes('super-secret') && !res.body.includes(sealedKeys) && !res.body.includes('AKIATESTKEY'));
  });

  it('are never in a response that returns workspace settings', async () => {
    const responses = await Promise.all([
      app.inject({ url: '/api/workspaces', headers: as(member) }),
      app.inject({ url: `/api/workspaces/${ownWs}`, headers: as(member) }),
      app.inject({ url: `/api/workspaces/${ownWs}/theme`, headers: as(member) }),
      app.inject({ method: 'PATCH', url: `/api/workspaces/${ownWs}/settings`, headers: as(owner), payload: { compact: true } }),
    ]);
    for (const res of responses) {
      assert.equal(res.statusCode, 200, res.body);
      assert.ok(!res.body.includes(sealedKeys) && !res.body.includes('team-files') && !res.body.includes('objectStorage'), res.body);
    }
    assert.ok(responses[0].body.includes('dark'), 'other settings are still returned');
  });

  it('cannot be overwritten or removed through the general settings update', async () => {
    await app.inject({
      method: 'PATCH',
      url: `/api/workspaces/${ownWs}/settings`,
      headers: as(owner),
      payload: { objectStorage: { region: 'eu-central-1', bucket: 'evil', credentials: 'forged' } },
    });
    const stored = ((await prisma.workspace.findUnique({ where: { id: ownWs } }))!.settings as any).objectStorage;
    assert.equal(stored.bucket, 'team-files');
  });

  it('keys sealed under another server secret ask an admin to connect again', async () => {
    const { initSecretBox, seal } = await import('../services/secretBox.js');
    initSecretBox('another-secret'.repeat(4));
    const foreign = seal({ accessKeyId: 'AKIAOTHER0000000000', secretAccessKey: 'other-secret-value' });
    initSecretBox('test-jwt-secret'.repeat(4));
    await prisma.$executeRaw`UPDATE "Workspace" SET settings = jsonb_set(settings, '{objectStorage,credentials}', to_jsonb(${foreign}::text)) WHERE id = ${ownWs}`;

    const res = await app.inject({ url: `/api/storage/status?workspaceId=${ownWs}`, headers: as(owner) });
    assert.equal(res.json().requiresReconnect, true);
    assert.equal(res.json().reachable, false);
  });

  it('disconnecting removes only the storage entry', async () => {
    const res = await app.inject({ method: 'DELETE', url: `/api/storage/disconnect?workspaceId=${ownWs}`, headers: as(owner) });
    assert.equal(res.statusCode, 200);
    const settings = (await prisma.workspace.findUnique({ where: { id: ownWs } }))!.settings as any;
    assert.equal(settings.objectStorage, undefined);
    assert.equal(settings.defaultTheme, 'dark');
    const status = await app.inject({ url: `/api/storage/status?workspaceId=${ownWs}`, headers: as(member) });
    assert.equal(status.json().provider, 'LOCAL');
  });
});
