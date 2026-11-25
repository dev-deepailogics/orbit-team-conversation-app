import { createHmac, timingSafeEqual } from 'crypto';
import { google } from 'googleapis';
import { prisma } from '@orbit/db';

export const GOOGLE_DRIVE_RECONNECT_MESSAGE = 'Google Drive authorization expired. Please reconnect Google Drive.';
export const GOOGLE_DRIVE_NOT_CONNECTED_MESSAGE =
  'Google Drive is not connected for this workspace. Ask a workspace admin to connect it.';

// Google-side problems (not connected, token revoked) must never be 401: the web client treats a 401 as
// "your Orbit session is over" and logs the user out.
export const GOOGLE_ERROR_STATUS = 409;

export function getOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI || 'http://localhost:4000/api/google/callback'
  );
}

export const isGoogleConfigured = () => !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;

export function getGoogleApiErrorMessage(error: any): string {
  if (!error || typeof error !== 'object') {
    return '';
  }

  return (
    error.response?.data?.error_description ||
    error.response?.data?.error ||
    error.errors?.[0]?.message ||
    error.message ||
    ''
  );
}

export function isGoogleAuthError(error: any): boolean {
  const status = error?.response?.status || error?.status || error?.code;
  const message = [
    error?.response?.data?.error,
    error?.response?.data?.error_description,
    error?.errors?.[0]?.reason,
    error?.errors?.[0]?.message,
    error?.message,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return (
    status === 401 ||
    message.includes('invalid_grant') ||
    message.includes('invalid credentials') ||
    message.includes('login required')
  );
}

export function getGoogleAuthErrorPayload(error: any) {
  if (!isGoogleAuthError(error)) return null;

  return {
    error: GOOGLE_DRIVE_RECONNECT_MESSAGE,
    code: 'GOOGLE_DRIVE_AUTH_EXPIRED',
    requiresReconnect: true,
  };
}

export function getConfiguredRootFolderIds(): string[] {
  const folderIds = process.env.GOOGLE_DRIVE_ROOT_FOLDER_IDS || process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '';

  return folderIds
    .split(',')
    .map((folderId) => folderId.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// OAuth `state`: which workspace is being connected and by whom. HMAC-signed with the client
// secret so it can't be forged, and short-lived. The callback hands it back to the web app, which
// finishes the connect with the signed-in user's token; /google/finish rejects a state started by
// someone else (stops an admin tricking another person into granting their Drive to the admin's workspace).
// ---------------------------------------------------------------------------------------------
export type ConnectState = { workspaceId: string; userId: string };
const STATE_TTL_MS = 10 * 60 * 1000;

const signState = (body: string) =>
  createHmac('sha256', process.env.GOOGLE_CLIENT_SECRET || '').update(`orbit-google:${body}`).digest('base64url');

export function sealConnectState(data: ConnectState, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...data, exp: now + STATE_TTL_MS })).toString('base64url');
  return `${body}.${signState(body)}`;
}

export function openConnectState(value: string | undefined, now = Date.now()): ConnectState | null {
  if (!process.env.GOOGLE_CLIENT_SECRET) return null;
  const [body, mac, extra] = (value || '').split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = Buffer.from(signState(body));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const { workspaceId, userId, exp } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof workspaceId !== 'string' || typeof userId !== 'string' || !(exp > now)) return null;
    return { workspaceId, userId };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Drive client for one workspace's connected Google account.
// ---------------------------------------------------------------------------------------------
export type DriveAuthError = { error: string; status: number; code?: string; requiresReconnect?: boolean };

export async function getWorkspaceDrive(
  workspaceId: string
): Promise<
  { drive: any; auth: any; rootFolderId: string; chatFolderId: string | null; updatedAt: string } | DriveAuthError
> {
  const connection = await prisma.googleConnection.findUnique({ where: { workspaceId } });

  if (!connection) {
    return { error: GOOGLE_DRIVE_NOT_CONNECTED_MESSAGE, code: 'GOOGLE_DRIVE_NOT_CONNECTED', status: GOOGLE_ERROR_STATUS };
  }

  const tokens = connection.tokens as any;
  const reconnect: DriveAuthError = {
    error: GOOGLE_DRIVE_RECONNECT_MESSAGE,
    code: 'GOOGLE_DRIVE_AUTH_EXPIRED',
    requiresReconnect: true,
    status: GOOGLE_ERROR_STATUS,
  };

  if (!tokens?.refresh_token) return reconnect;

  const oauth2Client = getOAuthClient();
  oauth2Client.setCredentials({
    ...tokens,
    expiry_date: tokens.expiry_date || 1,
  });

  try {
    await oauth2Client.getAccessToken();
  } catch (refreshErr) {
    if (isGoogleAuthError(refreshErr)) return reconnect;
  }

  const currentTokens = { ...tokens, ...oauth2Client.credentials };

  if (
    currentTokens.access_token !== tokens.access_token ||
    currentTokens.expiry_date !== tokens.expiry_date
  ) {
    try {
      await prisma.googleConnection.update({
        where: { workspaceId },
        data: { tokens: currentTokens },
      });
    } catch (saveErr) {
      console.error('Failed to update refreshed Google OAuth tokens:', saveErr);
    }
  }

  return {
    drive: google.drive({ version: 'v3', auth: oauth2Client }),
    auth: oauth2Client,
    rootFolderId: connection.rootFolderId || getConfiguredRootFolderIds()[0] || 'root',
    chatFolderId: connection.chatFolderId,
    updatedAt: connection.updatedAt.toISOString(),
  };
}

/** Finds (or creates) the "Orbit" folder that new project folders go in. */
export async function ensureOrbitRootFolder(drive: any): Promise<string | null> {
  const existing = await drive.files.list({
    q: "name = 'Orbit' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false",
    fields: 'files(id)',
    spaces: 'drive',
  });
  const found = existing.data.files?.[0]?.id;
  if (found) return found;

  const created = await drive.files.create({
    requestBody: { name: 'Orbit', mimeType: 'application/vnd.google-apps.folder' },
    fields: 'id',
  });
  return created.data.id || null;
}

/**
 * One-off, run on boot: the old server-wide account (GoogleOAuth) becomes the connection of the workspace
 * that owns the existing project media (else the oldest workspace). rootFolderId stays null so that workspace
 * keeps using GOOGLE_DRIVE_ROOT_FOLDER_IDS exactly as before.
 * ponytail: delete this and the GoogleOAuth model once every environment has booted it.
 */
export async function claimLegacyGoogleAccount(): Promise<void> {
  const legacy = await prisma.googleOAuth.findUnique({ where: { id: 'google_oauth' } });
  if (!legacy) return;

  const mediaRoot = await prisma.mediaFolder.findFirst({
    where: { isProjectRoot: true },
    orderBy: { createdAt: 'asc' },
    select: { projectId: true },
  });
  const project = mediaRoot
    ? await prisma.project.findUnique({ where: { id: mediaRoot.projectId }, select: { workspaceId: true } })
    : null;
  const workspaceId =
    project?.workspaceId ??
    (await prisma.workspace.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id;
  if (!workspaceId) return;

  await prisma.$transaction([
    // A workspace that already has its own connection keeps it.
    prisma.googleConnection.upsert({
      where: { workspaceId },
      create: { workspaceId, tokens: legacy.tokens as any },
      update: {},
    }),
    prisma.googleOAuth.delete({ where: { id: 'google_oauth' } }),
  ]);
  console.info(`Moved the server-wide Google Drive account to workspace ${workspaceId}.`);
}
