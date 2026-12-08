// Object storage (S3 / MEGA S4): keys, folder names, reads and deletes against a stand-in client, and how failures are
// reported. No credentials or network needed. Folder names read channels from a migrated scratch DB:
//   DATABASE_URL=postgresql://.../orbit_test npm test -w @orbit/server
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'stream';
import { text } from 'stream/consumers';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { prisma } from '@orbit/db';
import { S3StorageDriver, StorageUnavailableError, buildS3Key, isS3Key, uploadFolderName } from './s3Storage.js';

/** A stand-in S3 client holding objects in memory; records every request. */
function fakeS3(objects: Record<string, { body: Buffer; type: string }>) {
  const calls: string[] = [];
  const client = {
    async send(command: any) {
      const { Key, Range } = command.input;
      calls.push(`${command.constructor.name} ${Key}${Range ? ` ${Range}` : ''}`);
      const found = objects[Key];
      if (command instanceof DeleteObjectCommand) {
        delete objects[Key];
        return {};
      }
      if (!found) throw Object.assign(new Error('not found'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      if (command instanceof HeadObjectCommand) return { ContentLength: found.body.length, ContentType: found.type };
      if (command instanceof GetObjectCommand) {
        const [start, end] = (Range ?? 'bytes=0-').slice(6).split('-');
        return { Body: Readable.from([found.body.subarray(Number(start), end ? Number(end) + 1 : undefined)]) };
      }
      throw new Error(`unexpected ${command.constructor.name}`);
    },
  } as unknown as S3Client;
  return { driver: new S3StorageDriver({ shared: () => ({ client, bucket: 'test' }), ofWorkspace: async () => null }), calls };
}

const KEY = 's3/ws1/general/1700000000000-abcd1234-report.pdf';

describe('object storage keys', () => {
  it('are "s3/<workspace>/<folder>/<unique>-<name>", safe in a URL and never reused', () => {
    const a = buildS3Key('ws1', 'general', 'Q4 report (final).PDF');
    const b = buildS3Key('ws1', 'general', 'Q4 report (final).PDF');
    assert.match(a, /^s3\/ws1\/general\/\d+-[0-9a-f]{8}-Q4-report-final\.PDF$/);
    assert.notEqual(a, b);
    assert.ok(isS3Key(a));
    assert.match(buildS3Key('ws1', 'other-files', '../../etc/passwd'), /^s3\/ws1\/other-files\/\d+-[0-9a-f]{8}-passwd$/);
    assert.match(buildS3Key('ws1', 'other-files', 'ملف.docx'), /-file\.docx$/, 'a name with no safe characters left');
  });

  it('leave files stored on the server alone', () => {
    assert.equal(isS3Key('workspaces/ws1/2026-12/123-abc-photo.png'), false);
  });
});

describe('S3StorageDriver reads and deletes', () => {
  const objects = () => ({ [KEY]: { body: Buffer.from('abcdefghijklmnopqrstuvwxyz'), type: 'application/pdf' } });

  it('reads a file with its size and type, and the original name without the unique prefix', async () => {
    const { driver } = fakeS3(objects());
    const file = await driver.getFileStream(KEY);
    assert.equal(file?.size, 26);
    assert.equal(file?.mimeType, 'application/pdf');
    assert.equal(file?.fileName, 'report.pdf');
    assert.equal(await text(file!.stream as Readable), 'abcdefghijklmnopqrstuvwxyz');
  });

  it('serves byte ranges (video seeking), including 0-0', async () => {
    const { driver, calls } = fakeS3(objects());
    const range = async (start: number, end: number) => text((await driver.getFileStream(KEY, { start, end }))!.stream as Readable);
    assert.equal(await range(2, 4), 'cde');
    assert.equal(await range(0, 0), 'a');
    assert.ok(calls.includes(`GetObjectCommand ${KEY} bytes=2-4`));
  });

  it('does not download until the stream is read (the size check alone is a HEAD request)', async () => {
    const { driver, calls } = fakeS3(objects());
    const file = await driver.getFileStream(KEY);
    (file!.stream as Readable).destroy();
    assert.deepEqual(calls, [`HeadObjectCommand ${KEY}`]);
  });

  it('a missing file, a deleted file or a non-S3 key reads as missing', async () => {
    const { driver, calls } = fakeS3(objects());
    assert.equal(await driver.getFileStream('s3/ws1/general/nope.pdf'), null);
    assert.equal(await driver.deleteFile(KEY), true);
    assert.equal(await driver.getFileStream(KEY), null);
    const before = calls.length;
    assert.equal(await driver.getFileStream('workspaces/ws1/x.png'), null);
    assert.equal(await driver.deleteFile('workspaces/ws1/x.png'), false);
    assert.equal(calls.length, before, 'never sent to the bucket');
  });
});

describe('S3StorageDriver uploads', () => {
  it('refuses with a clear message when the bucket cannot be reached (never stores the file elsewhere)', async () => {
    const client = new S3Client({
      endpoint: 'http://127.0.0.1:1',
      region: 'us-east-1',
      forcePathStyle: true,
      maxAttempts: 1,
      credentials: { accessKeyId: 'x', secretAccessKey: 'y' },
    });
    const driver = new S3StorageDriver({ shared: () => ({ client, bucket: 'test' }), ofWorkspace: async () => null });
    await assert.rejects(
      driver.uploadFile({ stream: Readable.from([Buffer.from('hi')]), fileName: 'a.txt', mimeType: 'text/plain', workspaceId: 'ws1' }),
      (err) => err instanceof StorageUnavailableError && /try again/.test(err.message),
    );
  });

  it('reports a failure of the incoming file itself as it is (e.g. over the size limit)', async () => {
    const client = new S3Client({ endpoint: 'http://127.0.0.1:1', region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'x', secretAccessKey: 'y' } });
    const driver = new S3StorageDriver({ shared: () => ({ client, bucket: 'test' }), ofWorkspace: async () => null });
    const stream = new Readable({
      read() {
        this.destroy(Object.assign(new Error('too large'), { code: 'FST_REQ_FILE_TOO_LARGE' }));
      },
    });
    await assert.rejects(
      driver.uploadFile({ stream, fileName: 'big.bin', mimeType: 'application/octet-stream', workspaceId: 'ws1' }),
      (err: any) => err.code === 'FST_REQ_FILE_TOO_LARGE',
    );
  });
});

describe("a workspace's own bucket", () => {
  const own = (objects: Record<string, string>) =>
    ({
      async send(command: any) {
        const body = objects[command.input.Key];
        if (command instanceof DeleteObjectCommand) return {};
        if (body === undefined) throw Object.assign(new Error('nf'), { name: 'NotFound' });
        if (command instanceof HeadObjectCommand) return { ContentLength: body.length };
        return { Body: Readable.from([Buffer.from(body)]) };
      },
    }) as unknown as S3Client;

  it('reads "s3w/<workspace>/..." files from that workspace bucket and "s3/..." files from the shared one', async () => {
    const asked: string[] = [];
    const driver = new S3StorageDriver({
      shared: () => ({ client: own({ 's3/ws1/general/1-aaaaaaaa-a.txt': 'shared copy' }), bucket: 'shared' }),
      ofWorkspace: async (ws) => {
        asked.push(ws);
        return { client: own({ 's3w/ws1/general/1-aaaaaaaa-a.txt': 'own copy' }), bucket: 'own' };
      },
    });
    assert.equal(await text((await driver.getFileStream('s3w/ws1/general/1-aaaaaaaa-a.txt'))!.stream as Readable), 'own copy');
    assert.equal(await text((await driver.getFileStream('s3/ws1/general/1-aaaaaaaa-a.txt'))!.stream as Readable), 'shared copy');
    assert.deepEqual(asked, ['ws1'], 'the workspace named in the key');
  });

  it('after disconnecting, its files read as missing (and nothing is deleted anywhere)', async () => {
    const driver = new S3StorageDriver({ shared: () => null, ofWorkspace: async () => null });
    assert.equal(await driver.getFileStream('s3w/ws1/general/1-aaaaaaaa-a.txt'), null);
    assert.equal(await driver.deleteFile('s3w/ws1/general/1-aaaaaaaa-a.txt'), false);
  });

  it('with no bucket at all, uploads are left to the server (the stream untouched)', async () => {
    const driver = new S3StorageDriver({ shared: () => null, ofWorkspace: async () => null });
    const stream = Readable.from([Buffer.from('local')]);
    assert.equal(await driver.uploadFile({ stream, fileName: 'a.txt', mimeType: 'text/plain', workspaceId: 'ws1' }), null);
    assert.equal(await text(stream), 'local');
  });

  it('refuses uploads when its stored keys can no longer be read (never falls back to the shared bucket)', async () => {
    const sharedUsed: string[] = [];
    const driver = new S3StorageDriver({
      shared: () => (sharedUsed.push('x'), null),
      ofWorkspace: async () => 'unreadable',
    });
    await assert.rejects(
      driver.uploadFile({ stream: Readable.from([Buffer.from('x')]), fileName: 'a.txt', mimeType: 'text/plain', workspaceId: 'ws1' }),
      (err) => err instanceof StorageUnavailableError && /connect it again/.test(err.message),
    );
    assert.equal(sharedUsed.length, 0);
  });
});

describe('sealed secrets', () => {
  it('round-trip, never in clear text, and refuse tampering or another server secret', async () => {
    const { initSecretBox, seal, open } = await import('./secretBox.js');
    initSecretBox('x'.repeat(48));
    const secret = { accessKeyId: 'AKIAEXAMPLE1234', secretAccessKey: 'very-secret-value' };
    const sealed = seal(secret);
    assert.deepEqual(open(sealed), secret);
    assert.ok(!sealed.includes('very-secret-value') && !sealed.includes('AKIAEXAMPLE1234'));
    assert.notEqual(seal(secret), sealed, 'a fresh IV each time');
    const [v, iv, tag, body] = sealed.split('.');
    assert.equal(open([v, iv, tag, (body[0] === 'A' ? 'B' : 'A') + body.slice(1)].join('.')), null);
    initSecretBox('y'.repeat(48));
    assert.equal(open(sealed), null);
  });
});

describe('folders (for people browsing the bucket)', () => {
  const run = Date.now().toString(36);
  let workspaceId: string, owner: string;

  before(async () => {
    owner = (await prisma.user.create({ data: { email: `o-${run}@s3.example`, username: `o-${run}`, displayName: 'o', passwordHash: 'x' } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: 'S3', slug: `s3-${run}`, ownerId: owner } })).id;
  });

  after(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { email: { endsWith: '@s3.example' } } });
    await prisma.$disconnect();
  });

  it('uses the channel name, one folder for direct messages, and "other-files" without a channel', async () => {
    const ch = (name: string, type: 'PUBLIC' | 'PRIVATE' | 'DIRECT' | 'GROUP_DIRECT') =>
      prisma.channel.create({ data: { workspaceId, createdById: owner, name, type } }).then((c) => c.id);
    assert.equal(await uploadFolderName(await ch('design', 'PUBLIC')), 'design');
    assert.equal(await uploadFolderName(await ch('Finance Team', 'PRIVATE')), 'Finance-Team');
    assert.equal(await uploadFolderName(await ch(`dm-${run}`, 'DIRECT')), 'direct-messages');
    assert.equal(await uploadFolderName(await ch(`gdm-${run}`, 'GROUP_DIRECT')), 'direct-messages');
    assert.equal(await uploadFolderName(await ch('a/b\\c', 'PUBLIC')), 'a-b-c');
    assert.equal(await uploadFolderName(undefined), 'other-files');
    assert.equal(await uploadFolderName('no-such-channel'), 'other-files');
  });
});
