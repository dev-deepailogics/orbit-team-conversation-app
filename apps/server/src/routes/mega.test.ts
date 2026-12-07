// Integration test for per-workspace MEGA storage: who may attach/detach, and where uploads go. Real database, no
// network (the attached account here has a session that can't be opened, like one sealed under an old JWT_SECRET).
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { prisma } from '@orbit/db';

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-mega-test-'));
process.env.UPLOAD_DIR = uploadDir;

const run = Date.now().toString(36);
let app: FastifyInstance;
let owner: string, member: string;
let plainWs: string, megaWs: string;

const as = (userId: string) => ({ 'x-test-user': userId });

async function uploadFile(userId: string, workspaceId: string) {
  const fd = new FormData();
  fd.append('workspaceId', workspaceId);
  fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt');
  const req = new Request('http://local/upload', { method: 'POST', body: fd });
  return app.inject({
    method: 'POST',
    url: '/api/files/upload',
    payload: Buffer.from(await req.arrayBuffer()),
    headers: { ...as(userId), 'content-type': req.headers.get('content-type')! },
  });
}

before(async () => {
  const { megaRoutes } = await import('./mega.js');
  const { fileRoutes } = await import('./files.js');
  const { workspaceRoutes } = await import('./workspaces.js');
  const { initMegaSessionKey } = await import('../services/megaAuth.js');
  initMegaSessionKey('test-jwt-secret'.repeat(4));

  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  await app.register(multipart);
  await app.register(megaRoutes, { prefix: '/api' });
  await app.register(fileRoutes, { prefix: '/api/files' });
  await app.register(workspaceRoutes, { prefix: '/api/workspaces' });

  const mk = (n: string) =>
    prisma.user.create({ data: { email: `${n}-${run}@mega.example`, username: `${n}-${run}`, displayName: n, passwordHash: 'x' } });
  [owner, member] = (await Promise.all([mk('owner'), mk('member')])).map((u) => u.id);
  const ws = (slug: string) => prisma.workspace.create({ data: { name: 'Mega', slug: `${slug}-${run}`, ownerId: owner } }).then((w) => w.id);
  [plainWs, megaWs] = await Promise.all([ws('plain'), ws('mega')]);
  await prisma.workspaceMember.createMany({
    data: [plainWs, megaWs].flatMap((workspaceId) => [
      { workspaceId, userId: owner, role: 'OWNER' as const },
      { workspaceId, userId: member, role: 'MEMBER' as const },
    ]),
  });
  // Attached the way /api/mega/connect stores it, next to an ordinary setting; the session can't be opened here.
  await prisma.workspace.update({
    where: { id: megaWs },
    data: { settings: { defaultTheme: 'dark', mega: { email: 'team@mega.example', session: 'v1.not.a.session', updatedAt: new Date().toISOString() } } },
  });
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [plainWs, megaWs] } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@mega.example' } } });
  await prisma.$disconnect();
  await app.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

describe('MEGA status and permissions', () => {
  it('members see whether MEGA is attached; only owners/admins may manage it', async () => {
    const asMember = await app.inject({ url: `/api/mega/status?workspaceId=${plainWs}`, headers: as(member) });
    assert.equal(asMember.statusCode, 200);
    assert.deepEqual(asMember.json(), { connected: false, canManage: false });

    const asOwner = await app.inject({ url: `/api/mega/status?workspaceId=${plainWs}`, headers: as(owner) });
    assert.equal(asOwner.json().canManage, true);
  });

  it('an attached account whose session ended asks to attach again (never a 401)', async () => {
    const res = await app.inject({ url: `/api/mega/status?workspaceId=${megaWs}`, headers: as(member) });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.attached, true);
    assert.equal(body.connected, false);
    assert.equal(body.requiresReconnect, true);
    assert.equal(body.email, 'team@mega.example');
  });

  it('a member cannot attach or detach; bad input is refused before anything reaches MEGA', async () => {
    const attach = await app.inject({
      method: 'POST',
      url: '/api/mega/connect',
      headers: as(member),
      payload: { workspaceId: plainWs, email: 'x@mega.example', password: 'pw' },
    });
    assert.equal(attach.statusCode, 403);

    const detach = await app.inject({ method: 'DELETE', url: `/api/mega/disconnect?workspaceId=${megaWs}`, headers: as(member) });
    assert.equal(detach.statusCode, 403);
    assert.ok(((await prisma.workspace.findUnique({ where: { id: megaWs } }))!.settings as any).mega);

    const badEmail = await app.inject({
      method: 'POST',
      url: '/api/mega/connect',
      headers: as(owner),
      payload: { workspaceId: plainWs, email: 'not-an-email', password: 'pw' },
    });
    assert.equal(badEmail.statusCode, 400);
  });

  it('outsiders cannot even see the status', async () => {
    const stranger = await prisma.user.create({
      data: { email: `stranger-${run}@mega.example`, username: `stranger-${run}`, displayName: 's', passwordHash: 'x' },
    });
    const res = await app.inject({ url: `/api/mega/status?workspaceId=${megaWs}`, headers: as(stranger.id) });
    assert.equal(res.statusCode, 403);
  });
});

describe('the stored MEGA session stays on the server', () => {
  it('is never in a response that returns workspace settings', async () => {
    const responses = await Promise.all([
      app.inject({ url: '/api/workspaces', headers: as(member) }),
      app.inject({ url: `/api/workspaces/${megaWs}`, headers: as(member) }),
      app.inject({ url: `/api/workspaces/${megaWs}/theme`, headers: as(member) }),
      app.inject({ method: 'PATCH', url: `/api/workspaces/${megaWs}/settings`, headers: as(owner), payload: { compact: true } }),
    ]);
    for (const res of responses) {
      assert.equal(res.statusCode, 200, res.body);
      assert.ok(!res.body.includes('v1.not.a.session') && !res.body.includes('team@mega.example'), res.body);
    }
    assert.ok(responses[0].body.includes('dark'), 'other settings are still returned');
  });

  it('cannot be overwritten or removed through the general settings update', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/workspaces/${megaWs}/settings`,
      headers: as(owner),
      payload: { mega: { email: 'evil@mega.example', session: 'forged' } },
    });
    assert.equal(res.statusCode, 200);
    const mega = ((await prisma.workspace.findUnique({ where: { id: megaWs } }))!.settings as any).mega;
    assert.equal(mega.email, 'team@mega.example');
  });
});

describe('where uploads go', () => {
  it('a workspace without MEGA stores uploads on the server, as before', async () => {
    const res = await uploadFile(member, plainWs);
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.match(body.fileKey, new RegExp(`^workspaces/${plainWs}/`));
    assert.equal(body.storageProvider, 'LOCAL');
    assert.ok(fs.existsSync(path.join(uploadDir, body.fileKey)));
  });

  it('a workspace whose MEGA is attached but unusable refuses the upload with a clear message', async () => {
    const res = await uploadFile(member, megaWs);
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().code, 'STORAGE_UNAVAILABLE');
    assert.match(res.json().error, /attach MEGA again/);
    assert.equal(await prisma.attachment.count({ where: { workspaceId: megaWs } }), 0, 'nothing recorded');
  });

  it('after detaching, the workspace stores uploads on the server again', async () => {
    const detach = await app.inject({ method: 'DELETE', url: `/api/mega/disconnect?workspaceId=${megaWs}`, headers: as(owner) });
    assert.equal(detach.statusCode, 200);
    const settings = (await prisma.workspace.findUnique({ where: { id: megaWs } }))!.settings as any;
    assert.equal(settings.mega, undefined);
    assert.equal(settings.defaultTheme, 'dark', 'other settings are kept');

    const res = await uploadFile(member, megaWs);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().storageProvider, 'LOCAL');
  });
});

describe('MEGA folder names (for people browsing the account)', () => {
  it('uses the channel name, one shared folder for direct messages, and "Other files" without a channel', async () => {
    const { uploadFolderName, DM_FOLDER, OTHER_FOLDER } = await import('../services/megaStorage.js');
    const ch = (name: string, type: 'PUBLIC' | 'PRIVATE' | 'DIRECT' | 'GROUP_DIRECT') =>
      prisma.channel.create({ data: { workspaceId: plainWs, createdById: owner, name, type } }).then((c) => c.id);

    assert.equal(await uploadFolderName(await ch('design', 'PUBLIC')), 'design');
    assert.equal(await uploadFolderName(await ch('finance', 'PRIVATE')), 'finance');
    assert.equal(await uploadFolderName(await ch(`dm-${run}`, 'DIRECT')), DM_FOLDER);
    assert.equal(await uploadFolderName(await ch(`gdm-${run}`, 'GROUP_DIRECT')), DM_FOLDER);
    assert.equal(await uploadFolderName(await ch('a/b\\c', 'PUBLIC')), 'a-b-c', 'no path separators in a folder name');
    assert.equal(await uploadFolderName(undefined), OTHER_FOLDER);
    assert.equal(await uploadFolderName('no-such-channel'), OTHER_FOLDER);
  });
});
