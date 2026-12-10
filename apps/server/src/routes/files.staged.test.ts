// Integration test for discarding an unsent composer upload (DELETE /api/files/staged). Real database; run against a
// migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Fastify, { FastifyInstance } from 'fastify';
import { prisma } from '@orbit/db';

// Local storage in a throwaway folder (read when storage.ts loads, so set before the routes are imported).
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-staged-'));
process.env.UPLOAD_DIR = uploadDir;

const run = Date.now().toString(36);
let app: FastifyInstance;
let me: string, other: string, workspaceId: string, channelId: string, messageId: string;

/** A stored file plus its attachment record, as the composer's upload leaves it. */
async function upload(name: string, opts: { uploaderId?: string; fileKey?: string; messageId?: string } = {}) {
  const fileKey = opts.fileKey ?? `workspaces/${workspaceId}/test/${run}-${name}`;
  fs.mkdirSync(path.dirname(path.join(uploadDir, fileKey)), { recursive: true });
  fs.writeFileSync(path.join(uploadDir, fileKey), name);
  const record = await prisma.attachment.create({
    data: {
      workspaceId,
      channelId,
      messageId: opts.messageId,
      uploaderId: opts.uploaderId ?? me,
      fileName: name,
      fileKey,
      fileUrl: `/api/files/download/${fileKey}`,
      fileType: 'text/plain',
      fileSize: name.length,
      storageProvider: 'LOCAL',
    },
  });
  return { fileKey, id: record.id, onDisk: () => fs.existsSync(path.join(uploadDir, fileKey)) };
}

const discard = (fileKey: string, user = me) =>
  app.inject({ method: 'DELETE', url: `/api/files/staged?fileKey=${encodeURIComponent(fileKey)}`, headers: { 'x-test-user': user } });

before(async () => {
  const { fileRoutes } = await import('./files.js');
  app = Fastify();
  app.decorate('authenticate', async (req: any) => {
    req.user = { id: req.headers['x-test-user'], username: 'tester' };
  });
  await app.register(fileRoutes, { prefix: '/api/files' });

  const mk = (n: string) =>
    prisma.user.create({ data: { email: `${n}-${run}@staged.example`, username: `${n}-${run}`, displayName: n, passwordHash: 'x' } });
  const [a, b] = await Promise.all([mk('me'), mk('other')]);
  me = a.id;
  other = b.id;
  workspaceId = (await prisma.workspace.create({ data: { name: 'Staged', slug: `staged-${run}`, ownerId: me } })).id;
  channelId = (await prisma.channel.create({ data: { workspaceId, name: 'general', type: 'PUBLIC', createdById: me } })).id;
  messageId = (await prisma.message.create({ data: { channelId, userId: me, content: 'sent' } })).id;
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@staged.example' } } });
  await prisma.$disconnect();
  await app.close();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

describe('discarding an unsent upload', () => {
  it('deletes the uploader’s own unsent file and its record', async () => {
    const file = await upload('draft.txt');
    const res = await discard(file.fileKey);
    assert.equal(res.statusCode, 200);
    assert.equal(file.onDisk(), false);
    assert.equal(await prisma.attachment.count({ where: { id: file.id } }), 0);
  });

  it('refuses someone else’s upload and leaves it alone', async () => {
    const file = await upload('theirs.txt', { uploaderId: other });
    const res = await discard(file.fileKey);
    assert.equal(res.statusCode, 404);
    assert.equal(file.onDisk(), true);
    assert.equal(await prisma.attachment.count({ where: { id: file.id } }), 1);
  });

  it('never touches a file that was already sent', async () => {
    const file = await upload('sent.txt', { messageId });
    const res = await discard(file.fileKey);
    assert.equal(res.statusCode, 404);
    assert.equal(file.onDisk(), true);
  });

  it('keeps the stored file when the same file is also on a sent message', async () => {
    const sent = await upload('shared.txt', { messageId });
    const draft = await prisma.attachment.create({
      data: {
        workspaceId,
        channelId,
        uploaderId: me,
        fileName: 'shared.txt',
        fileKey: sent.fileKey,
        fileUrl: `/api/files/download/${sent.fileKey}`,
        fileType: 'text/plain',
        fileSize: 10,
        storageProvider: 'LOCAL',
      },
    });
    const res = await discard(sent.fileKey);
    assert.equal(res.statusCode, 200);
    assert.equal(await prisma.attachment.count({ where: { id: draft.id } }), 0, 'the unsent record goes');
    assert.equal(sent.onDisk(), true, 'the sent message still needs the file');
  });

  it('asks for a key', async () => {
    const res = await app.inject({ method: 'DELETE', url: '/api/files/staged', headers: { 'x-test-user': me } });
    assert.equal(res.statusCode, 400);
  });
});
