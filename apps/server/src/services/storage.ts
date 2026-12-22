import path from 'path';
import fs from 'fs';
import { pipeline } from 'stream/promises';
import { Readable, Transform } from 'stream';

/** Passes bytes through unchanged and reports the running total. */
function progressTap(onProgress: (loaded: number) => void) {
  let loaded = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      loaded += chunk.length;
      onProgress(loaded);
      cb(null, chunk);
    },
  });
}
import { S3StorageDriver, StorageUnavailableError, isS3Key, s3Config } from './s3Storage.js';
import { DriveStorageDriver, getWorkspaceDriveInfo, isDriveKey } from './driveStorage.js';
import { StorageTarget, VIDEO_LIBRARY, getChannelTargets, getWorkspaceStorageInfo, uploadTarget } from './workspaceStorage.js';
export { StorageUnavailableError } from './s3Storage.js';

export interface StorageDriver {
  providerName: string;
  uploadFile(params: {
    stream: NodeJS.ReadableStream;
    fileName: string;
    mimeType: string;
    workspaceId: string;
    channelId?: string;
    /** Folder in MEGA S4 / Google Drive; the channel's by default (s3Storage.ts uploadFolderName). */
    folder?: string;
    /** Called with the bytes stored so far, so the uploader can see real progress (not every driver reports it). */
    onProgress?: (loaded: number) => void;
  }): Promise<{
    fileKey: string;
    fileUrl: string;
    fileSize: number;
    storageProvider: string;
  }>;
  deleteFile(fileKey: string): Promise<boolean>;
  getFileStream(fileKey: string, options?: { start?: number; end?: number }): Promise<{
    stream: NodeJS.ReadableStream;
    size?: number;
    mimeType?: string;
    fileName?: string;
  } | null>;
  getFilePath?(fileKey: string): string;
}

/**
 * Local Storage Driver
 * Stores files in the server uploads folder or Docker volume.
 * Files are structured by workspace and month: uploads/workspaces/:workspaceId/:year-:month/:fileKey
 */
/** Root folder for stored files (Docker volume in production). */
export const UPLOAD_BASE_DIR = process.env.UPLOAD_DIR || path.resolve(process.cwd(), 'uploads');

export class LocalStorageDriver implements StorageDriver {
  public providerName = 'LOCAL';
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || UPLOAD_BASE_DIR;
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  public getFilePath(fileKey: string): string {
    // A storage key is always a path inside the uploads folder. Refuse anything that resolves outside it ("..").
    const base = path.resolve(this.baseDir);
    const resolved = path.resolve(base, fileKey);
    if (resolved !== base && !resolved.startsWith(base + path.sep)) {
      throw new Error('Invalid file key');
    }
    return resolved;
  }

  public async uploadFile({
    stream,
    fileName,
    workspaceId,
  }: {
    stream: NodeJS.ReadableStream;
    fileName: string;
    mimeType: string;
    workspaceId: string;
    channelId?: string;
  }): Promise<{
    fileKey: string;
    fileUrl: string;
    fileSize: number;
    storageProvider: string;
  }> {
    const date = new Date();
    const yearMonth = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const targetDir = path.join(this.baseDir, 'workspaces', workspaceId, yearMonth);

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const ext = path.extname(fileName) || '';
    const rawBase = path.basename(fileName, ext).replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeUniqueName = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}-${rawBase}${ext}`;

    const relativeKey = path.join('workspaces', workspaceId, yearMonth, safeUniqueName).replace(/\\/g, '/');
    const absolutePath = path.join(this.baseDir, relativeKey);

    const writeStream = fs.createWriteStream(absolutePath);
    try {
      await pipeline(stream, writeStream);
    } catch (err) {
      // Aborted / oversized / failed upload: don't leave a half-written orphan file on disk.
      await fs.promises.unlink(absolutePath).catch(() => {});
      throw err;
    }

    const stat = await fs.promises.stat(absolutePath);

    // URL used for web requests
    const fileUrl = `/api/files/download/${relativeKey}`;

    return {
      fileKey: relativeKey,
      fileUrl,
      fileSize: stat.size,
      storageProvider: this.providerName,
    };
  }

  public async deleteFile(fileKey: string): Promise<boolean> {
    try {
      const absolutePath = this.getFilePath(fileKey);
      if (fs.existsSync(absolutePath)) {
        await fs.promises.unlink(absolutePath);
        return true;
      }
      return false;
    } catch (err) {
      console.error(`Failed to delete local file: ${fileKey}`, err);
      return false;
    }
  }

  public async getFileStream(
    fileKey: string,
    options?: { start?: number; end?: number }
  ): Promise<{
    stream: NodeJS.ReadableStream;
    size?: number;
    fileName?: string;
  } | null> {
    let absolutePath: string;
    try {
      absolutePath = this.getFilePath(fileKey);
    } catch {
      return null;
    }
    if (!fs.existsSync(absolutePath)) {
      return null;
    }

    const stat = await fs.promises.stat(absolutePath);
    const stream = fs.createReadStream(absolutePath, options);
    return {
      stream,
      size: stat.size,
      fileName: path.basename(absolutePath),
    };
  }
}

const local = new LocalStorageDriver();
export const objectStorage = new S3StorageDriver();
export const driveStorage = new DriveStorageDriver();

/**
 * The storage every route uses. A new upload goes where an admin put its channel on the Media Management board: MEGA S4
 * (the workspace's own bucket, else the shared one; s3Storage.ts), Google Drive (the workspace's own; driveStorage.ts),
 * or this server. When the chosen one isn't connected the file is kept on the server; when it is connected but fails,
 * the upload is refused (never stored somewhere else). Uploads with no channel stay on the server. Reads and deletes
 * follow the file's key, so moving a channel never breaks the files it already has.
 */
export const storageDriver: StorageDriver = {
  providerName: 'AUTO',
  uploadFile: async (params) => {
    const target = await uploadTarget(params.workspaceId, params.channelId);
    // MEGA reports its own progress (bytes really sent on); for the others the bytes read from the stream are counted
    const counted =
      params.onProgress && target !== 'mega'
        ? { ...params, stream: (params.stream as Readable).pipe(progressTap(params.onProgress)) }
        : params;
    const stored =
      target === 'mega' ? await objectStorage.uploadFile(params) : target === 'drive' ? await driveStorage.uploadFile(counted) : null;
    return stored ?? local.uploadFile(counted);
  },
  deleteFile: (fileKey) => driverOf(fileKey).deleteFile(fileKey),
  getFileStream: (fileKey, options) => driverOf(fileKey).getFileStream(fileKey, options),
};

const driverOf = (fileKey: string) => (isS3Key(fileKey) ? objectStorage : isDriveKey(fileKey) ? driveStorage : local);

/** Where a stored file is, from its key. */
export const storageTargetOf = (fileKey: string): StorageTarget => (isS3Key(fileKey) ? 'mega' : isDriveKey(fileKey) ? 'drive' : 'server');

/** Provider names as the storage screens show them. */
export const STORAGE_LABELS: Record<StorageTarget, string> = { server: 'Orbit Server (VPS)', drive: 'Google Drive', mega: 'MEGA S4' };

export const STORAGE_NAMES: Record<StorageTarget, string> = { server: 'the Orbit server', drive: 'Google Drive', mega: 'MEGA S4' };

/** Whether the workspace can store files there now: MEGA S4 (its own bucket or Orbit's shared one) or a usable Drive. */
export async function isStorageConnected(workspaceId: string, target: StorageTarget): Promise<boolean> {
  if (target === 'mega') return !!s3Config() || !!(await getWorkspaceStorageInfo(workspaceId));
  if (target === 'drive') {
    const drive = await getWorkspaceDriveInfo(workspaceId);
    return !!drive && !drive.requiresReconnect;
  }
  return true;
}

/** MEGA S4 / Google Drive folder of the Video Library's recordings. */
export const VIDEOS_FOLDER = 'videos';

/** Where the Video Library's recordings are kept (its card on the Media Management board); the server by default. */
export async function videoLibraryTarget(workspaceId: string): Promise<StorageTarget> {
  return (await getChannelTargets(workspaceId))[VIDEO_LIBRARY] ?? 'server';
}

/** Stores a file in exactly that storage, never somewhere else: throws StorageUnavailableError when it isn't connected. */
export async function uploadTo(target: StorageTarget, params: Parameters<StorageDriver['uploadFile']>[0]) {
  const stored =
    target === 'mega' ? await objectStorage.uploadFile(params) : target === 'drive' ? await driveStorage.uploadFile(params) : await local.uploadFile(params);
  if (!stored) throw new StorageUnavailableError(`Connect ${STORAGE_NAMES[target]} first.`);
  return stored;
}

/**
 * Classify file types into readable storage categories
 */
export function classifyFileType(
  mimeType: string,
  fileName: string
): 'images' | 'videos' | 'audio' | 'documents' | 'archives' | 'code' | 'other' {
  const mime = (mimeType || '').toLowerCase();
  const ext = (path.extname(fileName) || '').toLowerCase();

  if (mime.startsWith('image/')) return 'images';
  if (mime.startsWith('video/')) return 'videos';
  if (mime.startsWith('audio/')) return 'audio';

  if (
    mime === 'application/pdf' ||
    mime.includes('word') ||
    mime.includes('document') ||
    mime.includes('presentation') ||
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.rtf', '.csv'].includes(ext)
  ) {
    return 'documents';
  }

  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('rar') ||
    mime.includes('7z') ||
    mime.includes('compressed') ||
    ['.zip', '.tar', '.gz', '.tgz', '.rar', '.7z', '.bz2'].includes(ext)
  ) {
    return 'archives';
  }

  if (
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime.includes('html') ||
    mime.includes('xml') ||
    [
      '.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.c', '.cpp', '.cs', '.go', '.rs',
      '.php', '.rb', '.sh', '.html', '.css', '.scss', '.json', '.yaml', '.yml', '.sql'
    ].includes(ext)
  ) {
    return 'code';
  }

  return 'other';
}

/**
 * Format bytes into human-readable strings (KB, MB, GB, TB)
 */
export function formatBytes(bytes: number, decimals: number = 2): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}
