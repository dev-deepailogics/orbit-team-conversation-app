// deleteUnusedFiles: a stored file is deleted only when nothing in Orbit still uses it. Real database; run against a
// migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { prisma } from '@orbit/db';

// Local storage in a throwaway folder (read when storage.ts loads, so set before it is imported).
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-stored-'));
process.env.UPLOAD_DIR = uploadDir;

const run = Date.now().toString(36);
let deleteUnusedFiles: typeof import('./storedFiles.js').deleteUnusedFiles;
let userId: string, workspaceId: string;

/** A file on disk; returns its key and a check for whether it is still there. */
function storedFile(name: string) {
  const fileKey = `workspaces/${workspaceId}/test/${run}-${name}`;
  fs.mkdirSync(path.dirname(path.join(uploadDir, fileKey)), { recursive: true });
  fs.writeFileSync(path.join(uploadDir, fileKey), name);
  return { fileKey, url: `/api/files/download/${fileKey}`, onDisk: () => fs.existsSync(path.join(uploadDir, fileKey)) };
}

const attachment = (fileKey: string, isDeleted: boolean) =>
  prisma.attachment.create({
    data: {
      workspaceId,
      uploaderId: userId,
      fileName: 'f',
      fileKey,
      fileUrl: `/api/files/download/${fileKey}`,
      fileType: 'text/plain',
      fileSize: 1,
      isDeleted,
    },
  });

before(async () => {
  ({ deleteUnusedFiles } = await import('./storedFiles.js'));
  userId = (await prisma.user.create({ data: { email: `u-${run}@stored.example`, username: `u-${run}`, displayName: 'u', passwordHash: 'x' } })).id;
  workspaceId = (await prisma.workspace.create({ data: { name: 'Stored', slug: `stored-${run}`, ownerId: userId } })).id;
});

after(async () => {
  await prisma.workspace.deleteMany({ where: { id: workspaceId } });
  await prisma.user.deleteMany({ where: { email: { endsWith: '@stored.example' } } });
  await prisma.$disconnect();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

describe('deleteUnusedFiles', () => {
  it('deletes a file whose records are all deleted', async () => {
    const file = storedFile('gone.txt');
    await attachment(file.fileKey, true);
    assert.equal(await deleteUnusedFiles([file.fileKey]), 1);
    assert.equal(file.onDisk(), false);
  });

  it('keeps a file another live record still uses (a forwarded copy)', async () => {
    const file = storedFile('forwarded.txt');
    await attachment(file.fileKey, true);
    await attachment(file.fileKey, false);
    assert.equal(await deleteUnusedFiles([file.fileKey]), 0);
    assert.equal(file.onDisk(), true);
  });

  it('keeps a file used as a profile picture', async () => {
    const file = storedFile('avatar.png');
    await prisma.user.update({ where: { id: userId }, data: { avatarUrl: file.url } });
    assert.equal(await deleteUnusedFiles([file.fileKey]), 0);
    assert.equal(file.onDisk(), true);
    await prisma.user.update({ where: { id: userId }, data: { avatarUrl: null } });
  });

  it('keeps the thumbnail of a live recording, and frees it once the recording is deleted', async () => {
    const video = storedFile('clip.webm');
    const thumb = storedFile('clip.jpeg');
    const att = await attachment(video.fileKey, false);
    const recording = await prisma.recording.create({
      data: { workspaceId, creatorId: userId, attachmentId: att.id, durationSec: 1, thumbnailUrl: thumb.url },
    });
    assert.equal(await deleteUnusedFiles([thumb.fileKey]), 0);
    assert.equal(thumb.onDisk(), true);

    await prisma.recording.update({ where: { id: recording.id }, data: { isDeleted: true } });
    assert.equal(await deleteUnusedFiles([thumb.fileKey]), 1);
    assert.equal(thumb.onDisk(), false);
  });

  it('ignores external links, empty keys and duplicates', async () => {
    const file = storedFile('twice.txt');
    assert.equal(await deleteUnusedFiles(['https://example.com/a.pdf', null, undefined, '', file.fileKey, file.fileKey]), 1);
  });
});
