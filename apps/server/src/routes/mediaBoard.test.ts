// Integration test for the Media Management board: who may see and move channels, where each channel's uploads then go,
// connecting a workspace's own Google Drive (the consent link and Google's redirect back), and the Drive driver against
// a stand-in Drive client. Real database, nothing leaves the machine.
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { text } from 'stream/consumers';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';

const run = Date.now().toString(36);
let app: FastifyInstance;
let owner: string, member: string;
let ws: string, otherWs: string;
let general: string, secret: string, dm: string, foreign: string;

const as = (userId: string) => ({ 'x-test-user': userId });

before(async () => {
  delete process.env.S3_BUCKET; // no shared bucket: MEGA counts as not connected
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-board-'));
  const { initSecretBox } = await import('../services/secretBox.js');
  initSecretBox('test-jwt-secret'.repeat(4));

  const { objectStorageRoutes, finishDriveCallback } = await import('./objectStorage.js');
  const { workspaceRoutes } = await import('./workspaces.js');
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  await app.register(objectStorageRoutes, { prefix: '/api/storage' });
  await app.register(workspaceRoutes, { prefix: '/api/workspaces' });
  app.get('/api/google/callback', (request, reply) => finishDriveCallback(request, reply));

  const mk = (n: string) =>
    prisma.user.create({ data: { email: `${n}-${run}@board.example`, username: `${n}-${run}`, displayName: n, passwordHash: 'x' } });
  [owner, member] = (await Promise.all([mk('owner'), mk('member')])).map((u) => u.id);
  const mkWs = (slug: string) => prisma.workspace.create({ data: { name: 'Board', slug: `${slug}-${run}`, ownerId: owner } }).then((w) => w.id);
  [ws, otherWs] = await Promise.all([mkWs('board'), mkWs('other')]);
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId: ws, userId: owner, role: 'OWNER' },
      { workspaceId: ws, userId: member, role: 'MEMBER' },
    ],
  });
  const ch = (workspaceId: string, name: string, type: 'PUBLIC' | 'PRIVATE' | 'DIRECT') =>
    prisma.channel.create({ data: { workspaceId, createdById: owner, name, type } }).then((c) => c.id);
  [general, secret, dm, foreign] = await Promise.all([
    ch(ws, 'general', 'PUBLIC'),
    ch(ws, 'secret', 'PRIVATE'),
    ch(ws, `dm-${run}`, 'DIRECT'),
    ch(otherWs, 'elsewhere', 'PUBLIC'),
  ]);
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: { in: [ws, otherWs] } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@board.example' } } });
  await prisma.$disconnect();
  await app.close();
  fs.rmSync(process.env.UPLOAD_DIR!, { recursive: true, force: true });
});

const moveTo = (channel: string, target: string, userId = owner) =>
  app.inject({ method: 'PUT', url: '/api/storage/channels', headers: as(userId), payload: { workspaceId: ws, channel, target } });

describe('the board', () => {
  it('is for owners and admins only', async () => {
    const res = await app.inject({ url: `/api/storage/board?workspaceId=${ws}`, headers: as(member) });
    assert.equal(res.statusCode, 403);
  });

  it('lists public and private channels and direct messages as one card, all on the server at first', async () => {
    const res = await app.inject({ url: `/api/storage/board?workspaceId=${ws}`, headers: as(owner) });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(
      body.channels.map((c: any) => [c.name, c.kind, c.target]),
      [
        ['general', 'public', 'server'],
        ['secret', 'private', 'server'],
        ['Direct messages', 'direct', 'server'],
      ],
    );
    assert.ok(!res.body.includes(dm) && !res.body.includes(foreign), 'no single DM, nothing from another workspace');
    assert.deepEqual(body.mega, { connected: false });
    assert.deepEqual(body.drive, { available: false, connected: false });
  });
});

describe('moving channels', () => {
  it('members cannot move channels; bad targets and other workspaces’ channels are refused', async () => {
    assert.equal((await moveTo(general, 'mega', member)).statusCode, 403);
    assert.equal((await moveTo(general, 'dropbox')).statusCode, 400);
    assert.equal((await moveTo(foreign, 'mega')).statusCode, 404);
    assert.equal((await moveTo(dm, 'mega')).statusCode, 404, 'a single DM is not a card');
  });

  it('refuses moving a channel to Google Drive or MEGA S4 before it is connected', async () => {
    for (const target of ['mega', 'drive']) {
      const res = await moveTo(general, target);
      assert.equal(res.statusCode, 409, target);
      assert.equal(res.json().code, 'STORAGE_NOT_CONNECTED');
    }
    assert.equal((await moveTo(general, 'server')).statusCode, 200, 'the server is always available');
    const settings = (await prisma.workspace.findUnique({ where: { id: ws } }))!.settings as any;
    assert.equal(settings?.channelStorage?.[general], undefined);
  });

  it('decides where each new upload goes', async () => {
    const { uploadTarget, saveWorkspaceStorage } = await import('../services/workspaceStorage.js');
    const { saveWorkspaceDrive } = await import('../services/driveStorage.js');
    // Connected (as the connect routes store them; nothing is uploaded in this test).
    await saveWorkspaceStorage(ws, 'eu-central-1', 'team-files', { accessKeyId: 'AKIATESTKEY00001234', secretAccessKey: 'x'.repeat(40) });
    await saveWorkspaceDrive(ws, 'team@example.com', '1//refresh');
    assert.equal((await moveTo(general, 'mega')).statusCode, 200);
    assert.equal((await moveTo('direct-messages', 'drive')).statusCode, 200);
    assert.equal(await uploadTarget(ws, general), 'mega');
    assert.equal(await uploadTarget(ws, secret), 'server');
    assert.equal(await uploadTarget(ws, dm), 'drive');
    assert.equal(await uploadTarget(ws, undefined), 'server', 'no channel: the server');
    assert.equal(await uploadTarget(ws, foreign), 'server', 'a channel of another workspace never picks this one’s storage');

    const board = (await app.inject({ url: `/api/storage/board?workspaceId=${ws}`, headers: as(owner) })).json();
    assert.equal(board.channels.find((c: any) => c.id === general).target, 'mega');
  });

  it('a channel whose storage was disconnected afterwards keeps its files on the server', async () => {
    const { removeWorkspaceStorage } = await import('../services/workspaceStorage.js');
    const { removeWorkspaceDrive } = await import('../services/driveStorage.js');
    await Promise.all([removeWorkspaceStorage(ws), removeWorkspaceDrive(ws)]);
    const { storageDriver } = await import('../services/storage.js');
    const stored = await storageDriver.uploadFile({
      stream: Readable.from([Buffer.from('hello')]),
      fileName: 'a.txt',
      mimeType: 'text/plain',
      workspaceId: ws,
      channelId: general,
    });
    assert.match(stored.fileKey, /^workspaces\//);
    await storageDriver.deleteFile(stored.fileKey);
  });

  it('cannot be changed or seen through the general workspace settings', async () => {
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/workspaces/${ws}/settings`,
      headers: as(owner),
      payload: { channelStorage: { [secret]: 'mega' }, googleDrive: { email: 'x', credentials: 'forged' }, compact: true },
    });
    assert.equal(patch.statusCode, 200);
    assert.ok(!patch.body.includes('channelStorage') && !patch.body.includes('googleDrive'));
    const settings = (await prisma.workspace.findUnique({ where: { id: ws } }))!.settings as any;
    assert.deepEqual(settings.channelStorage, { [general]: 'mega', 'direct-messages': 'drive' });
    assert.equal(settings.googleDrive, undefined);
    assert.equal(settings.compact, true);
  });

  it('moving back to the server removes only that channel', async () => {
    assert.equal((await moveTo(general, 'server')).statusCode, 200);
    const settings = (await prisma.workspace.findUnique({ where: { id: ws } }))!.settings as any;
    assert.deepEqual(settings.channelStorage, { 'direct-messages': 'drive' });
  });
});

describe('connecting Google Drive', () => {
  it('says so when Google sign-in is not set up on the server', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/storage/drive/connect', headers: as(owner), payload: { workspaceId: ws } });
    assert.equal(res.statusCode, 400);
  });

  it('gives owners a consent link asking only for files Orbit creates; members get none', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-client';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    const asMember = await app.inject({ method: 'POST', url: '/api/storage/drive/connect', headers: as(member), payload: { workspaceId: ws } });
    assert.equal(asMember.statusCode, 403);
    const res = await app.inject({ method: 'POST', url: '/api/storage/drive/connect', headers: as(owner), payload: { workspaceId: ws } });
    assert.equal(res.statusCode, 200);
    const url = new URL(res.json().url);
    assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
    assert.equal(url.searchParams.get('access_type'), 'offline');
    const { readConnectState } = await import('../services/driveStorage.js');
    assert.deepEqual(readConnectState(url.searchParams.get('state')!), { workspaceId: ws, userId: owner });
  });

  it("Google's redirect back refuses forged or expired links and admins who lost their rights", async () => {
    const back = async (query: string) => (await app.inject({ url: `/api/google/callback?${query}` })).headers.location;
    assert.match(String(await back('code=x&state=forged')), /subview=media&drive=expired$/);
    const { seal } = await import('../services/secretBox.js');
    const expired = seal({ w: ws, u: owner, exp: Date.now() - 1000, n: 'x' });
    assert.match(String(await back(`code=x&state=${encodeURIComponent(expired)}`)), /drive=expired$/);
    const asMember = seal({ w: ws, u: member, exp: Date.now() + 60_000, n: 'x' });
    assert.match(String(await back(`code=x&state=${encodeURIComponent(asMember)}`)), /drive=denied$/);
    const valid = seal({ w: ws, u: owner, exp: Date.now() + 60_000, n: 'x' });
    assert.match(String(await back(`error=access_denied&state=${encodeURIComponent(valid)}`)), /drive=cancelled$/);
    const settings = (await prisma.workspace.findUnique({ where: { id: ws } }))!.settings as any;
    assert.equal(settings.googleDrive, undefined, 'nothing saved');
  });

  it('keeps the token sealed and shows only the account email', async () => {
    const { saveWorkspaceDrive, getWorkspaceDriveInfo, removeWorkspaceDrive } = await import('../services/driveStorage.js');
    await saveWorkspaceDrive(ws, 'team@example.com', '1//refresh-token-value');
    const raw = JSON.stringify((await prisma.workspace.findUnique({ where: { id: ws } }))!.settings);
    assert.ok(!raw.includes('refresh-token-value'));
    const board = await app.inject({ url: `/api/storage/board?workspaceId=${ws}`, headers: as(owner) });
    const { connectedAt, ...drive } = board.json().drive;
    assert.deepEqual(drive, { available: true, connected: true, email: 'team@example.com', requiresReconnect: false });
    assert.ok(!Number.isNaN(Date.parse(connectedAt)), 'when it was connected (orders the columns)');
    assert.ok(!board.body.includes('refresh-token-value'));
    const disconnect = await app.inject({ method: 'DELETE', url: `/api/storage/drive/disconnect?workspaceId=${ws}`, headers: as(owner) });
    assert.equal(disconnect.statusCode, 200);
    assert.equal(await getWorkspaceDriveInfo(ws), null);
    await removeWorkspaceDrive(ws);
  });
});

describe('the Google Drive driver', () => {
  /** A stand-in Drive holding files in memory. */
  function fakeDrive() {
    const files: Record<string, { name: string; parents?: string[]; mimeType?: string; body?: Buffer; tag?: string }> = {};
    const calls: string[] = [];
    let next = 0;
    const notFound = () => Object.assign(new Error('File not found'), { code: 404 });
    const drive = {
      files: {
        async list({ q }: any) {
          calls.push('list');
          const tag = /value='([^']+)'/.exec(q)?.[1];
          const id = Object.keys(files).find((k) => files[k].tag === tag);
          return { data: { files: id ? [{ id }] : [] } };
        },
        async create({ requestBody, media }: any) {
          const id = `f${++next}`;
          const body = media ? Buffer.concat(await (media.body as Readable).toArray()) : undefined;
          files[id] = { name: requestBody.name, parents: requestBody.parents, mimeType: media?.mimeType, body, tag: requestBody.appProperties?.orbit };
          calls.push(`create ${requestBody.name}`);
          return { data: { id } };
        },
        async get({ fileId, alt }: any, opts?: any) {
          const f = files[fileId];
          if (!f) throw notFound();
          if (alt !== 'media') return { data: { size: String(f.body?.length ?? 0), mimeType: f.mimeType, trashed: false } };
          const range = opts?.headers?.Range as string | undefined;
          const [start, end] = range ? range.slice(6).split('-').map((n) => (n ? Number(n) : undefined)) : [];
          return { data: Readable.from([f.body!.subarray(start ?? 0, end === undefined ? undefined : end + 1)]) };
        },
        async delete({ fileId }: any) {
          if (!files[fileId]) throw notFound();
          delete files[fileId];
          return {};
        },
      },
    };
    return { drive, files, calls };
  }

  it('stores files in "Orbit - <workspace>/<channel folder>", reads ranges and deletes', async () => {
    const { DriveStorageDriver } = await import('../services/driveStorage.js');
    const { drive, files, calls } = fakeDrive();
    const driver = new DriveStorageDriver(async () => ({ drive: drive as any, folders: new Map() }));
    const upload = (name: string) =>
      driver.uploadFile({ stream: Readable.from([Buffer.from('abcdefghij')]), fileName: name, mimeType: 'text/plain', workspaceId: ws, channelId: general });

    const a = await upload('Q4 report (final).txt');
    const b = await upload('second.txt');
    assert.match(a!.fileKey, new RegExp(`^gd/${ws}/f\\d+/Q4-report-final\\.txt$`));
    assert.equal(a!.fileSize, 10);
    assert.equal(calls.filter((c) => c.startsWith('create')).length, 4, 'two folders made once, then two files');
    const fileA = files[a!.fileKey.split('/')[2]];
    assert.equal(fileA.name, 'Q4 report (final).txt', 'the original name in Drive');
    assert.equal(files[fileA.parents![0]].name, 'general');
    assert.equal(files[files[fileA.parents![0]].parents![0]].name, 'Orbit - Board');

    const read = await driver.getFileStream(a!.fileKey, { start: 2, end: 4 });
    assert.equal(await text(read!.stream as Readable), 'cde');
    assert.equal(read!.size, 10);
    assert.equal(await driver.deleteFile(b!.fileKey), true);
    assert.equal(await driver.getFileStream(b!.fileKey), null);
    assert.equal(await driver.getFileStream('workspaces/x/a.txt'), null);
  });

  it('with no Drive connected returns nothing (the server stores it); unreadable keys refuse the upload', async () => {
    const { DriveStorageDriver } = await import('../services/driveStorage.js');
    const { StorageUnavailableError } = await import('../services/s3Storage.js');
    const stream = () => Readable.from([Buffer.from('x')]);
    const none = new DriveStorageDriver(async () => null);
    assert.equal(await none.uploadFile({ stream: stream(), fileName: 'a', mimeType: 'text/plain', workspaceId: ws }), null);
    assert.equal(await none.getFileStream(`gd/${ws}/f1/a.txt`), null);
    const broken = new DriveStorageDriver(async () => 'unreadable');
    await assert.rejects(
      broken.uploadFile({ stream: stream(), fileName: 'a', mimeType: 'text/plain', workspaceId: ws }),
      (err) => err instanceof StorageUnavailableError && /connect it again/.test(err.message),
    );
  });
});
