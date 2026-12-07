import { randomBytes } from 'crypto';
import path from 'path';
import { Readable, Transform } from 'stream';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { prisma } from '@orbit/db';
import type { StorageDriver } from './storage.js';

/**
 * S3-compatible object storage (MEGA S4, or AWS S3 / MinIO / any S3 API). When it is configured, every new upload is
 * stored in the bucket; otherwise uploads stay on this server's disk.
 *
 *   S3_ENDPOINT     e.g. https://s3.g.s4.mega.io (MEGA S4). Leave empty for AWS S3.
 *   S3_REGION       e.g. eu-central-1
 *   S3_BUCKET       the bucket (it must exist)
 *   S3_ACCESS_KEY   access key id
 *   S3_SECRET_KEY   secret access key
 *
 * Keys look like "s3/<workspaceId>/<folder>/<unique>-<file name>": the "s3/" prefix tells reads and deletes that the
 * file is in the bucket (files stored on disk keep their "workspaces/..." keys), and the folder part only makes the
 * bucket easy to browse: a file is always found by its full key.
 */
export const S3_KEY_PREFIX = 's3/';
const DM_FOLDER = 'direct-messages';
const OTHER_FOLDER = 'other-files';

/** The upload is refused because the bucket can't be used right now; it is never stored somewhere else instead. */
export class StorageUnavailableError extends Error {
  readonly code = 'STORAGE_UNAVAILABLE';
}

export const isS3Key = (fileKey: string) => fileKey.startsWith(S3_KEY_PREFIX);

type S3Config = { client: S3Client; bucket: string };

/** Read when first needed (the server loads .env after its imports run); null when S3 is not configured. */
let cached: S3Config | null | undefined;
export function s3Config(): S3Config | null {
  if (cached !== undefined) return cached;
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
  if (!S3_BUCKET || !S3_ACCESS_KEY || !S3_SECRET_KEY) return (cached = null);
  const client = new S3Client({
    endpoint: S3_ENDPOINT || undefined,
    region: S3_REGION || 'us-east-1',
    forcePathStyle: !!S3_ENDPOINT, // S3-compatible services (MEGA S4, MinIO) use path-style bucket addressing
    credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY },
    // Never wait forever on a hung connection: fail, and let the SDK's retries (3 attempts) take over.
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 120_000 },
  });
  return (cached = { client, bucket: S3_BUCKET });
}

/** A path segment that is safe in a URL and readable in a bucket browser. */
const safeSegment = (text: string, fallback: string) =>
  text
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 80) || fallback;

/** The folder an upload goes in: the channel's name, one folder for direct messages, or "other-files" (no channel). */
export async function uploadFolderName(channelId?: string): Promise<string> {
  if (!channelId) return OTHER_FOLDER;
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { name: true, type: true } });
  if (!channel) return OTHER_FOLDER;
  if (channel.type === 'DIRECT' || channel.type === 'GROUP_DIRECT') return DM_FOLDER;
  return safeSegment(channel.name, OTHER_FOLDER);
}

/** "s3/<workspace>/<folder>/<time>-<random>-<name>"; unique, so an upload never overwrites another file. */
export function buildS3Key(workspaceId: string, folder: string, fileName: string): string {
  const ext = safeSegment(path.extname(fileName).slice(1), '');
  const base = safeSegment(path.basename(fileName, path.extname(fileName)), 'file');
  const unique = `${Date.now()}-${randomBytes(4).toString('hex')}`;
  return `${S3_KEY_PREFIX}${safeSegment(workspaceId, 'workspace')}/${folder}/${unique}-${base}${ext ? `.${ext}` : ''}`;
}

/** Counts the bytes passing through (an upload stream has no size up front). */
function byteCounter() {
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      counter.bytes += chunk.length;
      callback(null, chunk);
    },
  }) as Transform & { bytes: number };
  counter.bytes = 0;
  return counter;
}

/** Starts the download only when the stream is first read, so a stream that is never used costs nothing. */
function lazyStream(open: () => Promise<Readable>): Readable {
  let source: Readable | undefined;
  let opening = false;
  const out = new Readable({
    read() {
      if (source) return void source.resume();
      if (opening) return;
      opening = true;
      open().then(
        (s) => {
          source = s;
          if (out.destroyed) return void s.destroy();
          s.on('data', (chunk) => {
            if (!out.push(chunk)) s.pause();
          });
          s.on('end', () => out.push(null));
          s.on('error', (err) => out.destroy(err));
        },
        (err) => out.destroy(err),
      );
    },
    destroy(err, callback) {
      source?.destroy();
      callback(err);
    },
  });
  return out;
}

const isNotFound = (err: any) => err?.name === 'NotFound' || err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404;

export class S3StorageDriver implements StorageDriver {
  public providerName = 'S3';

  constructor(private config: () => S3Config | null = s3Config) {}

  get enabled(): boolean {
    return !!this.config();
  }

  async uploadFile({ stream, fileName, mimeType, workspaceId, channelId }: Parameters<StorageDriver['uploadFile']>[0]) {
    const s3 = this.config();
    if (!s3) throw new Error('S3 storage is not configured');

    const key = buildS3Key(workspaceId, await uploadFolderName(channelId), fileName);
    const counter = byteCounter();
    let streamFailed = false;
    (stream as Readable)
      .on('error', (err) => {
        streamFailed = true;
        counter.destroy(err);
      })
      .pipe(counter);

    try {
      // Multipart under the hood for large files; an unsent remainder is aborted on failure (no orphan parts).
      await new Upload({
        client: s3.client,
        params: { Bucket: s3.bucket, Key: key, Body: counter, ContentType: mimeType || 'application/octet-stream' },
      }).done();
    } catch (err: any) {
      // A failure of the incoming file itself (too large, aborted by the browser) is the caller's to report.
      if (streamFailed || String(err?.code || '').startsWith('FST_')) throw err;
      console.error(`Object storage upload failed (${key}):`, err?.name, err?.message);
      throw new StorageUnavailableError('Could not store the file in object storage. Please try again.');
    }

    return { fileKey: key, fileUrl: `/api/files/download/${key}`, fileSize: counter.bytes, storageProvider: this.providerName };
  }

  async getFileStream(fileKey: string, options?: { start?: number; end?: number }) {
    const s3 = this.config();
    if (!s3 || !isS3Key(fileKey)) return null;
    let head;
    try {
      head = await s3.client.send(new HeadObjectCommand({ Bucket: s3.bucket, Key: fileKey }));
    } catch (err: any) {
      if (!isNotFound(err)) console.error(`Object storage read failed (${fileKey}):`, err?.name, err?.message);
      return null;
    }
    const range = options ? `bytes=${options.start ?? 0}-${options.end ?? ''}` : undefined;
    const stream = lazyStream(async () => {
      const res = await s3.client.send(new GetObjectCommand({ Bucket: s3.bucket, Key: fileKey, Range: range }));
      return res.Body as Readable;
    });
    stream.on('error', (err) => console.error(`Object storage download failed (${fileKey}):`, err?.message));
    return {
      stream,
      size: head.ContentLength ?? 0,
      mimeType: head.ContentType || undefined,
      fileName: fileKey.split('/').pop()?.replace(/^\d+-[0-9a-f]{8}-/, ''),
    };
  }

  async deleteFile(fileKey: string): Promise<boolean> {
    const s3 = this.config();
    if (!s3 || !isS3Key(fileKey)) return false;
    try {
      await s3.client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: fileKey }));
      return true;
    } catch (err: any) {
      console.error(`Object storage delete failed (${fileKey}):`, err?.name, err?.message);
      return false;
    }
  }
}
