import path from 'path';
import fs from 'fs';
import { pipeline } from 'stream/promises';
import { prisma } from '@orbit/db';
import { getWorkspaceDrive } from './driveAuth.js';
import { ensureChannelFolder, WorkspaceDrive } from './driveFolders.js';
import { getWorkspaceMega } from './megaAuth.js';
import { deleteMegaFile, getMegaFileStream, megaUploadProblem, parseMegaKey, uploadToMega } from './megaStorage.js';

export interface StorageDriver {
  providerName: string;
  uploadFile(params: {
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
export class LocalStorageDriver implements StorageDriver {
  public providerName = 'LOCAL';
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || process.env.UPLOAD_DIR || path.resolve(process.cwd(), 'uploads');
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

// ---------------------------------------------------------------------------------------------
// Google Drive storage: the workspace's connected Google account. Keys look like
// "gdrive/<workspaceId>/<driveFileId>", so reads and deletes know where a file lives without a DB lookup.
// ---------------------------------------------------------------------------------------------
const DRIVE_KEY_PREFIX = 'gdrive/';

/** Upload refused: Drive isn't usable and the workspace chose to block uploads instead of saving on the server. */
export class StorageBlockedError extends Error {}

/** What a workspace does with uploads when its Google Drive isn't connected (Workspace.settings.chatStorageFallback). */
export type ChatStorageFallback = 'server' | 'block';

export function parseDriveKey(fileKey: string): { workspaceId: string; fileId: string } | null {
  if (!fileKey.startsWith(DRIVE_KEY_PREFIX)) return null;
  const [workspaceId, fileId, ...rest] = fileKey.slice(DRIVE_KEY_PREFIX.length).split('/');
  return workspaceId && fileId && rest.length === 0 ? { workspaceId, fileId } : null;
}

async function uploadToDrive(
  ws: WorkspaceDrive,
  params: { stream: NodeJS.ReadableStream; fileName: string; mimeType: string; workspaceId: string; channelId: string }
) {
  const folderId = await ensureChannelFolder(ws, params.workspaceId, params.channelId);
  const res = await ws.drive.files.create({
    requestBody: { name: params.fileName, parents: [folderId] },
    media: { mimeType: params.mimeType, body: params.stream },
    fields: 'id, size',
    supportsAllDrives: true,
  });
  const fileKey = `${DRIVE_KEY_PREFIX}${params.workspaceId}/${res.data.id}`;
  return {
    fileKey,
    fileUrl: `/api/files/download/${fileKey}`,
    fileSize: Number(res.data.size || 0),
    storageProvider: 'GOOGLE_DRIVE',
  };
}

async function getDriveFileStream(fileKey: string, options?: { start?: number; end?: number }) {
  const key = parseDriveKey(fileKey);
  if (!key) return null;
  const ws = await getWorkspaceDrive(key.workspaceId);
  if ('error' in ws) return null; // disconnected / expired: the file can't be read until Drive is reconnected
  try {
    const meta = await ws.drive.files.get({ fileId: key.fileId, fields: 'size, mimeType, name', supportsAllDrives: true });
    const range = options ? `bytes=${options.start ?? 0}-${options.end ?? ''}` : undefined;
    const media = await ws.drive.files.get(
      { fileId: key.fileId, alt: 'media', supportsAllDrives: true },
      { responseType: 'stream', headers: range ? { Range: range } : undefined }
    );
    return {
      stream: media.data as NodeJS.ReadableStream,
      size: Number(meta.data.size || 0),
      mimeType: meta.data.mimeType || undefined,
      fileName: meta.data.name || undefined,
    };
  } catch (err) {
    console.error(`Failed to read Google Drive file ${fileKey}:`, err);
    return null;
  }
}

async function deleteDriveFile(fileKey: string): Promise<boolean> {
  const key = parseDriveKey(fileKey);
  if (!key) return false;
  const ws = await getWorkspaceDrive(key.workspaceId);
  if ('error' in ws) return false;
  try {
    await ws.drive.files.delete({ fileId: key.fileId, supportsAllDrives: true });
    return true;
  } catch (err) {
    console.error(`Failed to delete Google Drive file ${fileKey}:`, err);
    return false;
  }
}

const localDriver = new LocalStorageDriver();

/** Cloud storage isn't usable: save on this server, or refuse if the workspace chose chatStorageFallback = 'block'. */
async function fallbackUpload(params: Parameters<StorageDriver['uploadFile']>[0], provider: string, reason: string) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: params.workspaceId },
    select: { settings: true },
  });
  if ((workspace?.settings as any)?.chatStorageFallback === 'block') {
    throw new StorageBlockedError(`Uploads are saved to ${provider} in this workspace, but it is unavailable (${reason})`);
  }
  return localDriver.uploadFile(params);
}

/**
 * The storage every upload goes through. Chat uploads (those with a channelId) go to the workspace's MEGA account
 * when one is attached, else to its Google Drive when connected. When the chosen cloud is unavailable they go to this
 * server, or nowhere if the workspace set chatStorageFallback = 'block' (an attached but broken MEGA never silently
 * switches to Drive). Everything else (avatars, doc images, ticket files) stays on this server.
 * Reads and deletes follow the file's key, so files saved anywhere before keep working.
 */
export const storageDriver: StorageDriver = {
  providerName: 'AUTO',

  async uploadFile(params) {
    if (!params.channelId) return localDriver.uploadFile(params);

    const mega = await getWorkspaceMega(params.workspaceId);
    if (!('error' in mega)) {
      try {
        return await uploadToMega(mega, { ...params, channelId: params.channelId });
      } catch (err) {
        // The upload stream is used up by now, so a refusal is reported rather than saved elsewhere.
        const problem = megaUploadProblem(err);
        throw problem ? new StorageBlockedError(problem) : err;
      }
    }
    if (mega.code !== 'MEGA_NOT_CONNECTED') return fallbackUpload(params, 'MEGA', mega.error);

    const ws = await getWorkspaceDrive(params.workspaceId);
    if (!('error' in ws)) return uploadToDrive(ws, { ...params, channelId: params.channelId });
    return fallbackUpload(params, 'Google Drive', ws.error);
  },

  deleteFile: (fileKey) =>
    parseMegaKey(fileKey)
      ? deleteMegaFile(fileKey)
      : parseDriveKey(fileKey)
        ? deleteDriveFile(fileKey)
        : localDriver.deleteFile(fileKey),

  getFileStream: (fileKey, options) =>
    parseMegaKey(fileKey)
      ? getMegaFileStream(fileKey, options)
      : parseDriveKey(fileKey)
        ? getDriveFileStream(fileKey, options)
        : localDriver.getFileStream(fileKey, options),
};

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
