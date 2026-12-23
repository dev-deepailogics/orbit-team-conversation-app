import axios from 'axios';
import { UPLOAD_LIMITS, uploadRejectionReason } from '@orbit/types';
import { api } from './api';
import { getSocket } from './socket';

/** What the server returns for an uploaded (staged) file; the attachment row is created when the message is sent. */
export interface UploadedFile {
  workspaceId: string;
  channelId?: string;
  uploaderId: string;
  fileName: string;
  fileKey: string;
  fileUrl: string;
  fileType: string;
  fileSize: number;
  storageProvider: string;
  uploader?: { id: string; username: string; displayName: string; avatarUrl?: string | null } | null;
  /** Set on a recorded voice message (see VOICE_MESSAGE_LIMITS). Plain uploads leave these out. */
  isVoiceMessage?: boolean;
  durationMs?: number | null;
  waveform?: number[];
}

export interface UploadOptions {
  workspaceId?: string;
  channelId?: string;
  /** 0-100, called as bytes are sent. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** A recorded voice clip: the server converts WebM/Ogg to .m4a so iOS can play it. */
  voice?: boolean;
}

/**
 * Real progress of an upload in two legs: the browser sending the file to the Orbit server (first half) and the server
 * storing it (MEGA etc.; second half, reported by the server over the socket). Returns what to give the upload
 * (a progress id for the server) and how to feed it the browser's own progress.
 */
function twoLegProgress(opts: UploadOptions) {
  const progressId = `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let browser = 0;
  let server = 0;
  let serverPhase = false;
  let finished = false;
  const report = () => {
    if (finished) return;
    const pct = serverPhase ? (browser + server) / 2 : browser;
    opts.onProgress?.(Math.min(99, Math.round(pct)));
  };
  const onServer = (e: { progressId: string; loaded: number; total: number }) => {
    if (e.progressId !== progressId) return;
    serverPhase = true;
    server = e.total ? Math.min(100, (e.loaded / e.total) * 100) : 0;
    report();
  };
  const socket = getSocket();
  socket.on('upload:progress', onServer);
  return {
    progressId,
    browser: (percent: number) => {
      browser = percent;
      report();
    },
    done: () => {
      finished = true;
      socket.off('upload:progress', onServer);
      opts.onProgress?.(100);
    },
    abort: () => {
      finished = true;
      socket.off('upload:progress', onServer);
    },
  };
}

export class UploadCancelledError extends Error {
  constructor() {
    super('Upload cancelled');
    this.name = 'UploadCancelledError';
  }
}

export const isUploadCancelled = (err: unknown) =>
  err instanceof UploadCancelledError || axios.isCancel(err) || (err as any)?.name === 'CanceledError';

/** Why this file can't be uploaded (blocked type or over the size limit), or null when it can. */
export const validateUploadFile = (file: File) => uploadRejectionReason(file.name, file.size);

/** Splits files into ones that can be uploaded and readable messages for the ones that can't. */
export function partitionUploadable(files: File[]): { accepted: File[]; rejected: string[] } {
  const accepted: File[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    const reason = validateUploadFile(file);
    if (reason) rejected.push(`${file.name}: ${reason}`);
    else accepted.push(file);
  }
  return { accepted, rejected };
}

/** Readable error text for a failed upload. */
export const uploadErrorMessage = (err: any, fallback = 'File upload failed') =>
  err?.response?.data?.error || err?.message || fallback;

const RETRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Network errors, timeouts, 5xx and 429 are worth retrying; other 4xx mean the request itself is wrong. */
const isRetryable = (err: any) => {
  const status = err?.response?.status;
  return !status || status >= 500 || status === 408 || status === 429;
};

async function withRetry<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new UploadCancelledError();
    try {
      return await run();
    } catch (err) {
      if (isUploadCancelled(err) || signal?.aborted) throw new UploadCancelledError();
      if (attempt >= RETRIES - 1 || !isRetryable(err)) throw err;
      await sleep(500 * 2 ** attempt); // 0.5s, 1s
    }
  }
}

/** One multipart request: used for files that fit in a single chunk (most images and documents). */
async function uploadSingle(file: File, opts: UploadOptions): Promise<UploadedFile> {
  const form = new FormData();
  if (opts.workspaceId) form.append('workspaceId', opts.workspaceId);
  if (opts.channelId) form.append('channelId', opts.channelId);
  form.append('file', file);
  const query = new URLSearchParams();
  if (opts.workspaceId) query.set('workspaceId', opts.workspaceId);
  if (opts.channelId) query.set('channelId', opts.channelId);
  if (opts.voice) query.set('voice', '1');
  const progress = twoLegProgress(opts);
  query.set('progressId', progress.progressId);
  const qs = query.toString();

  try {
    const res = await withRetry(
      () =>
        api.post<UploadedFile>(`/api/files/upload?${qs}`, form, {
          headers: { 'Content-Type': 'multipart/form-data' },
          signal: opts.signal,
          onUploadProgress: (e) => e.total && progress.browser((e.loaded / e.total) * 100),
        }),
      opts.signal,
    );
    progress.done();
    return res.data;
  } catch (err) {
    progress.abort();
    throw err;
  }
}

/** Large files: sent as fixed-size chunks, a few at a time, each retried on its own; the server joins them. */
async function uploadChunked(file: File, opts: UploadOptions): Promise<UploadedFile> {
  const { signal } = opts;
  const progress = twoLegProgress(opts);
  try {
    return await uploadChunkedInner(file, opts, progress);
  } catch (err) {
    progress.abort();
    throw err;
  }
}

async function uploadChunkedInner(file: File, opts: UploadOptions, progress: ReturnType<typeof twoLegProgress>): Promise<UploadedFile> {
  const { signal } = opts;
  const init = await withRetry(
    () =>
      api.post<{ uploadId: string; chunkSize: number; totalChunks: number }>(
        '/api/files/uploads/init',
        {
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || undefined,
          workspaceId: opts.workspaceId,
          channelId: opts.channelId,
        },
        { signal },
      ),
    signal,
  );
  const { uploadId, chunkSize, totalChunks } = init.data;

  // Bytes confirmed per chunk, so progress never goes backwards when a chunk is retried.
  const sent = new Array<number>(totalChunks).fill(0);
  const report = () => {
    const loaded = sent.reduce((a, b) => a + b, 0);
    progress.browser((loaded / file.size) * 100);
  };

  let next = 0;
  const worker = async () => {
    while (next < totalChunks) {
      const index = next++;
      const blob = file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize));
      await withRetry(async () => {
        sent[index] = 0;
        await api.put(`/api/files/uploads/${uploadId}/chunks/${index}`, blob, {
          headers: { 'Content-Type': 'application/octet-stream' },
          signal,
          onUploadProgress: (e) => {
            sent[index] = Math.min(e.loaded, blob.size);
            report();
          },
        });
        sent[index] = blob.size;
        report();
      }, signal);
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(UPLOAD_LIMITS.parallelChunks, totalChunks) }, worker));
    const done = await withRetry(
      // `{}` rather than no body: the api client always sends Content-Type: application/json, and the
      // server rejects an empty JSON body.
      () => api.post<UploadedFile>(`/api/files/uploads/${uploadId}/complete?progressId=${progress.progressId}`, {}, { signal }),
      signal,
    );
    progress.done();
    return done.data;
  } catch (err) {
    // Free the server-side chunks right away instead of waiting for the 24h sweep.
    api.delete(`/api/files/uploads/${uploadId}`).catch(() => {});
    throw err;
  }
}

/** A file picked in a composer but not uploaded yet: it only goes to storage when the message is actually sent. */
export type StagedLocalFile = UploadedFile & { localFile?: File };

export const isLocalFile = (a: unknown): a is StagedLocalFile & { localFile: File } =>
  typeof File !== 'undefined' && !!a && (a as StagedLocalFile).localFile instanceof File;

/** Holds a picked file in the browser only (nothing is sent to the server). `fileUrl` is a local preview URL. */
export function stageLocalFile(file: File, opts: { workspaceId?: string; channelId?: string; uploaderId?: string }): StagedLocalFile {
  return {
    workspaceId: opts.workspaceId ?? '',
    channelId: opts.channelId,
    uploaderId: opts.uploaderId ?? '',
    fileName: file.name,
    fileKey: '',
    fileUrl: URL.createObjectURL(file),
    fileType: file.type || 'application/octet-stream',
    fileSize: file.size,
    storageProvider: 'local',
    localFile: file,
  };
}

/** Frees the preview URL of a local file that was removed or sent. */
export function releaseLocalFile(a: unknown) {
  const url = (a as StagedLocalFile | null | undefined)?.fileUrl;
  if (isLocalFile(a) && url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

/**
 * Uploads one file to Orbit's storage. Small files go in one request, large ones (up to 500 MB) in chunks.
 * Throws UploadCancelledError when `signal` is aborted; check the file with validateUploadFile() first.
 */
export async function uploadFile(file: File, opts: UploadOptions = {}): Promise<UploadedFile> {
  const reason = validateUploadFile(file);
  if (reason) throw new Error(reason);
  return file.size > UPLOAD_LIMITS.chunkBytes ? uploadChunked(file, opts) : uploadSingle(file, opts);
}
