import { randomBytes } from 'crypto';
import { Readable } from 'stream';
import { google } from 'googleapis';
import { prisma } from '@orbit/db';
import { open, seal } from './secretBox.js';
import { DRIVE_SETTINGS_KEY } from './workspaceStorage.js';
import { getOAuthClient, isGoogleAuthError } from './driveAuth.js';
import { StorageUnavailableError, byteCounter, lazyStream, safeFileName, safeSegment, uploadFolderName } from './s3Storage.js';
import type { StorageDriver } from './storage.js';

/**
 * A workspace's own Google Drive, used to store the uploads of the channels an admin moved to "Google Drive" on the
 * Media Management page. Kept in the "googleDrive" key of the workspace's existing settings JSON (no table of its own):
 * the refresh token is sealed (secretBox.ts), written only here, and removed from every response that returns workspace
 * settings. This is separate from the project media library's Drive (driveAuth.ts / routes/drive.ts).
 *
 * Orbit asks only for the "drive.file" scope: it can see and change the files it created, nothing else in the Drive.
 * Files go in "Orbit - <workspace>/<channel folder>/". Keys look like "gd/<workspaceId>/<driveFileId>/<file name>".
 */
export const DRIVE_KEY_PREFIX = 'gd/';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_TYPE = 'application/vnd.google-apps.folder';
const STATE_TTL_MS = 10 * 60_000;

type StoredEntry = { email: string; credentials: string; updatedAt: string };
type DriveClient = ReturnType<typeof google.drive>;
type DriveConfig = { drive: DriveClient; folders: Map<string, Promise<string>> };

export const isDriveKey = (fileKey: string) => fileKey.startsWith(DRIVE_KEY_PREFIX);
export const driveConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

// ---------------------------------------------------------------------------------------------
// Connecting (OAuth): the consent link carries a sealed, short-lived state naming the workspace and the admin
// ---------------------------------------------------------------------------------------------

type ConnectState = { w: string; u: string; exp: number; n: string };

export function driveConnectUrl(workspaceId: string, userId: string): string {
  const state = seal({ w: workspaceId, u: userId, exp: Date.now() + STATE_TTL_MS, n: randomBytes(8).toString('hex') });
  return getOAuthClient().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: [DRIVE_SCOPE], state });
}

/** The workspace and admin a consent link was made for, or null when it is forged, altered or expired. */
export function readConnectState(state: string): { workspaceId: string; userId: string } | null {
  const data = open<ConnectState>(state);
  if (!data?.w || !data?.u || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
  return { workspaceId: data.w, userId: data.u };
}

/** Exchanges the code Google sent back for a refresh token and the account's email. */
export async function finishDriveConnect(code: string): Promise<{ email: string; refreshToken: string }> {
  const client = getOAuthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) throw new Error('Google did not return a refresh token');
  client.setCredentials(tokens);
  const about = await google.drive({ version: 'v3', auth: client }).about.get({ fields: 'user(emailAddress)' });
  return { email: about.data.user?.emailAddress || 'Google account', refreshToken: tokens.refresh_token };
}

// ---------------------------------------------------------------------------------------------
// Reading, saving, removing
// ---------------------------------------------------------------------------------------------

async function readEntry(workspaceId: string): Promise<StoredEntry | null> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const entry = (workspace?.settings as Record<string, any> | null)?.[DRIVE_SETTINGS_KEY];
  return entry && typeof entry.credentials === 'string' ? entry : null;
}

/** What the page shows: the connected account's email, never the token. */
export async function getWorkspaceDriveInfo(workspaceId: string) {
  const entry = await readEntry(workspaceId);
  return entry ? { email: entry.email, updatedAt: entry.updatedAt, requiresReconnect: !open(entry.credentials) } : null;
}

/** A Drive client for the workspace, 'unreadable' when its token can't be opened, or null when none is connected. */
const clients = new Map<string, { credentials: string; config: DriveConfig }>();
export async function getWorkspaceDrive(workspaceId: string): Promise<DriveConfig | 'unreadable' | null> {
  const entry = await readEntry(workspaceId);
  if (!entry) {
    clients.delete(workspaceId);
    return null;
  }
  const cachedClient = clients.get(workspaceId);
  if (cachedClient?.credentials === entry.credentials) return cachedClient.config;
  const secret = open<{ refreshToken: string }>(entry.credentials);
  if (!secret?.refreshToken) return 'unreadable';
  const auth = getOAuthClient();
  auth.setCredentials({ refresh_token: secret.refreshToken }); // access tokens are refreshed automatically
  const config: DriveConfig = { drive: google.drive({ version: 'v3', auth }), folders: new Map() };
  clients.set(workspaceId, { credentials: entry.credentials, config });
  return config;
}

export async function saveWorkspaceDrive(workspaceId: string, email: string, refreshToken: string) {
  const entry: StoredEntry = { email, credentials: seal({ refreshToken }), updatedAt: new Date().toISOString() };
  await prisma.$executeRaw`
    UPDATE "Workspace"
    SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), ${`{${DRIVE_SETTINGS_KEY}}`}::text[], ${JSON.stringify(entry)}::jsonb)
    WHERE id = ${workspaceId}`;
  clients.delete(workspaceId);
}

/**
 * Disconnects it: the token is forgotten. Files stay in that Drive and open in Orbit again once the same account is
 * connected. (The grant isn't revoked at Google: that would also cut off every other place using the same account.)
 */
export async function removeWorkspaceDrive(workspaceId: string) {
  await prisma.$executeRaw`UPDATE "Workspace" SET settings = settings - ${DRIVE_SETTINGS_KEY} WHERE id = ${workspaceId}`;
  clients.delete(workspaceId);
}

// ---------------------------------------------------------------------------------------------
// The driver
// ---------------------------------------------------------------------------------------------

const isNotFound = (err: any) => err?.code === 404 || err?.status === 404 || err?.response?.status === 404;
const escape = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Finds or creates a folder Orbit made, recognised by a private tag (so renaming it in Drive changes nothing). */
async function folder(drive: DriveClient, tag: string, name: string, parent?: string): Promise<string> {
  const parentQuery = parent ? ` and '${escape(parent)}' in parents` : '';
  const found = await drive.files.list({
    q: `mimeType='${FOLDER_TYPE}' and trashed=false and appProperties has { key='orbit' and value='${escape(tag)}' }${parentQuery}`,
    fields: 'files(id)',
    pageSize: 1,
  });
  const id = found.data.files?.[0]?.id;
  if (id) return id;
  const created = await drive.files.create({
    requestBody: { name, mimeType: FOLDER_TYPE, parents: parent ? [parent] : undefined, appProperties: { orbit: tag } },
    fields: 'id',
  });
  return created.data.id!;
}

export class DriveStorageDriver {
  public providerName = 'GOOGLE_DRIVE';

  constructor(private lookup: typeof getWorkspaceDrive = getWorkspaceDrive) {}

  /** The workspace's folder for a channel, created once and remembered. */
  private folderFor(config: DriveConfig, workspaceId: string, channelFolder: string): Promise<string> {
    let pending = config.folders.get(channelFolder);
    if (!pending) {
      pending = (async () => {
        const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
        const root = await folder(config.drive, `root:${workspaceId}`, `Orbit - ${workspace?.name || 'workspace'}`);
        return folder(config.drive, `channel:${workspaceId}:${channelFolder}`, channelFolder, root);
      })();
      pending.catch(() => config.folders.delete(channelFolder)); // try again next time
      config.folders.set(channelFolder, pending);
    }
    return pending;
  }

  /** Stores the file in the workspace's Drive; null when none is connected. Throws StorageUnavailableError on failure. */
  async uploadFile({ stream, fileName, mimeType, workspaceId, channelId, folder }: Parameters<StorageDriver['uploadFile']>[0]) {
    const config = await this.lookup(workspaceId);
    if (config === 'unreadable') {
      throw new StorageUnavailableError("This workspace's Google Drive can't be used any more. Ask a workspace admin to connect it again.");
    }
    if (!config) return null;

    const counter = byteCounter();
    let streamFailed = false;
    (stream as Readable)
      .on('error', (err) => {
        streamFailed = true;
        counter.destroy(err);
      })
      .pipe(counter);

    try {
      const parent = await this.folderFor(config, workspaceId, folder ?? (await uploadFolderName(channelId)));
      const created = await config.drive.files.create({
        requestBody: { name: fileName || 'file', parents: [parent] },
        media: { mimeType: mimeType || 'application/octet-stream', body: counter },
        fields: 'id',
      });
      const key = `${DRIVE_KEY_PREFIX}${safeSegment(workspaceId, 'workspace')}/${created.data.id}/${safeFileName(fileName)}`;
      return { fileKey: key, fileUrl: `/api/files/download/${key}`, fileSize: counter.bytes, storageProvider: this.providerName };
    } catch (err: any) {
      counter.destroy();
      if (streamFailed || String(err?.code || '').startsWith('FST_')) throw err;
      console.error('Google Drive upload failed:', err?.code, err?.message);
      throw new StorageUnavailableError(
        isGoogleAuthError(err)
          ? "Google Drive access has expired. Ask a workspace admin to connect Google Drive again."
          : 'Could not store the file in Google Drive. Please try again.',
      );
    }
  }

  /** "gd/<workspace>/<driveFileId>/<name>" -> the workspace's Drive and the file's id. */
  private async locate(fileKey: string) {
    if (!isDriveKey(fileKey)) return null;
    const [workspaceId, fileId] = fileKey.slice(DRIVE_KEY_PREFIX.length).split('/');
    if (!workspaceId || !fileId) return null;
    const config = await this.lookup(workspaceId);
    return config && config !== 'unreadable' ? { drive: config.drive, fileId } : null;
  }

  async getFileStream(fileKey: string, options?: { start?: number; end?: number }) {
    const found = await this.locate(fileKey);
    if (!found) return null;
    const { drive, fileId } = found;
    let meta;
    try {
      meta = (await drive.files.get({ fileId, fields: 'size,mimeType,trashed' })).data;
    } catch (err: any) {
      if (!isNotFound(err)) console.error(`Google Drive read failed (${fileKey}):`, err?.code, err?.message);
      return null;
    }
    if (meta.trashed) return null;
    const range = options ? `bytes=${options.start ?? 0}-${options.end ?? ''}` : undefined;
    const stream = lazyStream(async () => {
      const res = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'stream', headers: range ? { Range: range } : {} });
      return res.data as unknown as Readable;
    });
    stream.on('error', (err) => console.error(`Google Drive download failed (${fileKey}):`, err?.message));
    return { stream, size: Number(meta.size ?? 0), mimeType: meta.mimeType || undefined, fileName: fileKey.split('/').pop() };
  }

  async deleteFile(fileKey: string): Promise<boolean> {
    const found = await this.locate(fileKey);
    if (!found) return false;
    try {
      await found.drive.files.delete({ fileId: found.fileId });
      return true;
    } catch (err: any) {
      if (!isNotFound(err)) console.error(`Google Drive delete failed (${fileKey}):`, err?.code, err?.message);
      return false;
    }
  }
}
