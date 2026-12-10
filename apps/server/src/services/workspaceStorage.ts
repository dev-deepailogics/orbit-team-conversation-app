import { randomBytes } from 'crypto';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { prisma } from '@orbit/db';
import { open, seal } from './secretBox.js';

/**
 * A workspace's own MEGA S4 account. When connected, that workspace's uploads go to its bucket instead of the shared
 * one (S3_* in .env). It is kept in the "objectStorage" key of the workspace's existing settings JSON (no table of its
 * own): the keys are sealed (secretBox.ts), the entry is written only here, one key at a time in a single statement so
 * other settings are never overwritten, and it is removed from every response that returns workspace settings.
 *
 * Only MEGA S4 endpoints can be used, chosen by region: an admin never gives the server a URL to call.
 */
export const STORAGE_SETTINGS_KEY = 'objectStorage';
/** The workspace's own Google Drive (driveStorage.ts). */
export const DRIVE_SETTINGS_KEY = 'googleDrive';
/** Which channels store their uploads in Google Drive or MEGA S4 (the Media Management board); others use the server. */
export const CHANNEL_STORAGE_KEY = 'channelStorage';
/** Settings keys written only through /api/storage and never returned with the workspace's settings. */
const PROTECTED_KEYS = [STORAGE_SETTINGS_KEY, DRIVE_SETTINGS_KEY, CHANNEL_STORAGE_KEY];

export const MEGA_S4_REGIONS: Record<string, { label: string; endpoint: string; signingRegion: string }> = {
  'eu-central-1': { label: 'Amsterdam', endpoint: 'https://s3.eu-central-1.s4.mega.io', signingRegion: 'eu-central-1' },
  'eu-central-2': { label: 'Luxembourg', endpoint: 'https://s3.eu-central-2.s4.mega.io', signingRegion: 'eu-central-2' },
  'ca-central-1': { label: 'Montreal', endpoint: 'https://s3.ca-central-1.s4.mega.io', signingRegion: 'ca-central-1' },
  'ca-west-1': { label: 'Vancouver', endpoint: 'https://s3.ca-west-1.s4.mega.io', signingRegion: 'ca-west-1' },
};

export type StorageCredentials = { accessKeyId: string; secretAccessKey: string };
type StoredEntry = { region: string; bucket: string; keyHint: string; credentials: string; updatedAt: string };
export type S3Config = { client: S3Client; bucket: string };

export function makeClient(endpoint: string | undefined, region: string, credentials: StorageCredentials): S3Client {
  return new S3Client({
    endpoint,
    region,
    forcePathStyle: !!endpoint, // S3-compatible services (MEGA S4, MinIO) use path-style bucket addressing
    credentials,
    // Never wait forever on a hung connection: fail, and let the SDK's retries (3 attempts) take over.
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 120_000 },
  });
}

const megaClient = (region: string, credentials: StorageCredentials) => {
  const r = MEGA_S4_REGIONS[region];
  return makeClient(r.endpoint, r.signingRegion, credentials);
};

// ---------------------------------------------------------------------------------------------
// Keeping it out of responses
// ---------------------------------------------------------------------------------------------

/** Workspace settings as clients may see them (and may write them): without the storage entries. */
export function withoutStorageSettings<T>(settings: T): T {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
  if (!PROTECTED_KEYS.some((key) => key in settings)) return settings;
  const rest = { ...(settings as Record<string, unknown>) };
  for (const key of PROTECTED_KEYS) delete rest[key];
  return rest as T;
}

/** A workspace object as clients may see it. */
export const withoutStorageSettingsOf = <T extends { settings?: unknown }>(workspace: T): T =>
  workspace && 'settings' in workspace ? { ...workspace, settings: withoutStorageSettings(workspace.settings) } : workspace;

// ---------------------------------------------------------------------------------------------
// Reading, connecting, disconnecting
// ---------------------------------------------------------------------------------------------

async function readEntry(workspaceId: string): Promise<StoredEntry | null> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const entry = (workspace?.settings as Record<string, any> | null)?.[STORAGE_SETTINGS_KEY];
  return entry && typeof entry.credentials === 'string' && typeof entry.bucket === 'string' && MEGA_S4_REGIONS[entry.region]
    ? entry
    : null;
}

/** What the status shows: which bucket, never the keys (only the last characters of the access key id). */
export async function getWorkspaceStorageInfo(workspaceId: string) {
  const entry = await readEntry(workspaceId);
  if (!entry) return null;
  return { region: entry.region, regionLabel: MEGA_S4_REGIONS[entry.region].label, bucket: entry.bucket, keyHint: entry.keyHint, updatedAt: entry.updatedAt };
}

/**
 * The workspace's own bucket: a client for it, 'unreadable' when its keys can't be opened (sealed under another
 * JWT_SECRET), or null when it has none. Clients are reused while the stored entry is unchanged.
 */
const clients = new Map<string, { credentials: string; config: S3Config }>();
export async function getWorkspaceStorage(workspaceId: string): Promise<S3Config | 'unreadable' | null> {
  const entry = await readEntry(workspaceId);
  if (!entry) {
    clients.delete(workspaceId);
    return null;
  }
  const cachedClient = clients.get(workspaceId);
  if (cachedClient?.credentials === entry.credentials) return cachedClient.config;
  const credentials = open<StorageCredentials>(entry.credentials);
  if (!credentials?.accessKeyId || !credentials?.secretAccessKey) return 'unreadable';
  const config = { client: megaClient(entry.region, credentials), bucket: entry.bucket };
  clients.set(workspaceId, { credentials: entry.credentials, config });
  return config;
}

/**
 * Proves the keys can write to and delete from the bucket before anything is saved, so a wrong key, bucket or region
 * is reported at once instead of on the first upload. Returns null when it works, else a message for the admin.
 */
export async function checkStorageAccess(region: string, bucket: string, credentials: StorageCredentials): Promise<string | null> {
  const client = megaClient(region, credentials);
  const probe = `s3w/.orbit-check-${randomBytes(6).toString('hex')}`;
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: probe, Body: 'ok' }));
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: probe }));
    return null;
  } catch (err: any) {
    const status = err?.$metadata?.httpStatusCode;
    if (err?.name === 'NoSuchBucket' || status === 404) return `There is no bucket called "${bucket}" in that account.`;
    if (['InvalidAccessKeyId', 'SignatureDoesNotMatch'].includes(err?.name)) return 'The access key or secret key is wrong.';
    if (err?.name === 'AccessDenied' || status === 403) return 'These keys are not allowed to write to that bucket.';
    if (err?.name === 'PermanentRedirect' || status === 301) return 'That bucket is in a different region.';
    console.warn('Object storage check failed:', err?.name, err?.message);
    return 'Could not reach MEGA S4. Check the region and try again.';
  } finally {
    client.destroy();
  }
}

export async function saveWorkspaceStorage(workspaceId: string, region: string, bucket: string, credentials: StorageCredentials) {
  const entry: StoredEntry = {
    region,
    bucket,
    keyHint: `…${credentials.accessKeyId.slice(-4)}`,
    credentials: seal(credentials),
    updatedAt: new Date().toISOString(),
  };
  await prisma.$executeRaw`
    UPDATE "Workspace"
    SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), ${`{${STORAGE_SETTINGS_KEY}}`}::text[], ${JSON.stringify(entry)}::jsonb)
    WHERE id = ${workspaceId}`;
  clients.delete(workspaceId);
}

/** Disconnects it. Files stay in that bucket; the ones stored there won't open in Orbit until it is connected again. */
export async function removeWorkspaceStorage(workspaceId: string) {
  await prisma.$executeRaw`UPDATE "Workspace" SET settings = settings - ${STORAGE_SETTINGS_KEY} WHERE id = ${workspaceId}`;
  clients.delete(workspaceId);
}

// ---------------------------------------------------------------------------------------------
// Where each channel's uploads go (the Media Management board)
// ---------------------------------------------------------------------------------------------

export const STORAGE_TARGETS = ['server', 'drive', 'mega'] as const;
export type StorageTarget = (typeof STORAGE_TARGETS)[number];
/** Direct and group messages move together, as one card. */
export const DIRECT_MESSAGES = 'direct-messages';
/** All Video Library recordings move together too, as one card (they belong to no channel). */
export const VIDEO_LIBRARY = 'video-library';

/** Channel id (or DIRECT_MESSAGES) -> 'drive' | 'mega'. A channel that isn't listed uses the server. */
export async function getChannelTargets(workspaceId: string): Promise<Record<string, StorageTarget>> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const map = (workspace?.settings as Record<string, any> | null)?.[CHANNEL_STORAGE_KEY];
  if (!map || typeof map !== 'object') return {};
  return Object.fromEntries(Object.entries(map).filter(([, t]) => t === 'drive' || t === 'mega')) as Record<string, StorageTarget>;
}

/** Moves one channel; one statement, so two admins moving different channels at once never undo each other. */
export async function setChannelTarget(workspaceId: string, channel: string, target: StorageTarget) {
  if (target === 'server') {
    await prisma.$executeRaw`
      UPDATE "Workspace"
      SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), ${`{${CHANNEL_STORAGE_KEY}}`}::text[], COALESCE(settings->${CHANNEL_STORAGE_KEY}, '{}'::jsonb) - ${channel})
      WHERE id = ${workspaceId}`;
  } else {
    await prisma.$executeRaw`
      UPDATE "Workspace"
      SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), ${`{${CHANNEL_STORAGE_KEY}}`}::text[], COALESCE(settings->${CHANNEL_STORAGE_KEY}, '{}'::jsonb) || jsonb_build_object(${channel}::text, ${target}::text))
      WHERE id = ${workspaceId}`;
  }
}

/** Where a new upload goes: the target of its channel (DMs share one), the server when it has no channel. */
export async function uploadTarget(workspaceId: string, channelId?: string): Promise<StorageTarget> {
  if (!channelId) return 'server';
  const [channel, targets] = await Promise.all([
    prisma.channel.findUnique({ where: { id: channelId }, select: { workspaceId: true, type: true } }),
    getChannelTargets(workspaceId),
  ]);
  if (!channel || channel.workspaceId !== workspaceId) return 'server';
  const key = channel.type === 'DIRECT' || channel.type === 'GROUP_DIRECT' ? DIRECT_MESSAGES : channelId;
  return targets[key] ?? 'server';
}
