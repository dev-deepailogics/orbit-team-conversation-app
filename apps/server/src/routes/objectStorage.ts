import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { getWorkspaceAccess } from '../services/permissions.js';
import { audit } from '../services/audit.js';
import { s3Config } from '../services/s3Storage.js';
import { STORAGE_NAMES, isStorageConnected, videoLibraryTarget } from '../services/storage.js';
import { isVideoLibraryMoving, moveVideoLibrary, videoLibraryStatus } from '../services/recordingStorage.js';
import { prisma } from '@orbit/db';
import {
  DIRECT_MESSAGES,
  MEGA_S4_REGIONS,
  VIDEO_LIBRARY,
  STORAGE_TARGETS,
  checkStorageAccess,
  getChannelTargets,
  getWorkspaceStorage,
  getWorkspaceStorageInfo,
  removeWorkspaceStorage,
  saveWorkspaceStorage,
  setChannelTarget,
} from '../services/workspaceStorage.js';
import {
  driveConfigured,
  driveConnectUrl,
  finishDriveConnect,
  getWorkspaceDriveInfo,
  readConnectState,
  removeWorkspaceDrive,
  saveWorkspaceDrive,
} from '../services/driveStorage.js';

// Where a workspace's uploaded files are stored (see services/s3Storage.ts and services/workspaceStorage.ts):
//   GET    /api/storage/status?workspaceId=      members: own MEGA S4 account, the shared bucket, or this server
//   POST   /api/storage/connect                  owners/admins: connect (or replace) the workspace's own MEGA S4 account
//   DELETE /api/storage/disconnect?workspaceId=  owners/admins: disconnect it (back to the shared bucket / server)
//   GET    /api/storage/board?workspaceId=       owners/admins: the Media Management board (channels and where each stores files)
//   PUT    /api/storage/channels                 owners/admins: move a channel to the server, Google Drive or MEGA S4;
//                                                 "video-library" moves every recording (and where new ones go)
//   POST   /api/storage/drive/connect            owners/admins: a Google consent link for the workspace's own Drive
//   DELETE /api/storage/drive/disconnect?workspaceId=
// Google sends the admin back to /api/google/callback (the registered redirect), which hands over to finishDriveCallback.
// Responses name the bucket, region and Google account only, never keys or tokens.

const userIdOf = (request: FastifyRequest) => (request.user as { id: string }).id;

/** Workspace members may see where files are stored; only owners/admins may change it. */
async function checkAccess(
  userId: string,
  workspaceId: string,
  manage: boolean,
): Promise<{ canManage: boolean } | { error: string; status: number }> {
  if (!workspaceId) return { error: 'Workspace ID missing', status: 400 };
  const access = await getWorkspaceAccess(userId, workspaceId);
  if (!access.isMember && access.systemRole !== 'SUPER_ADMIN') return { error: 'You are not a member of this workspace', status: 403 };
  if (manage && !access.can('manageMembers')) return { error: 'Only workspace owners and admins can change file storage', status: 403 };
  return { canManage: access.can('manageMembers') };
}

const reachable = (config: { client: any; bucket: string }) =>
  config.client
    .send(new HeadBucketCommand({ Bucket: config.bucket }))
    .then(() => true)
    .catch(() => false);

/** MEGA S4 and Google Drive as the storage columns show them: connected or not, and to which account. */
async function storageConnections(workspaceId: string) {
  const [own, drive] = await Promise.all([getWorkspaceStorageInfo(workspaceId), getWorkspaceDriveInfo(workspaceId)]);
  const shared = s3Config();
  return {
    mega: own
      ? { connected: true, label: `Bucket "${own.bucket}" · ${own.regionLabel}`, connectedAt: own.updatedAt }
      : shared
        ? { connected: true, label: `Orbit's shared bucket "${shared.bucket}"`, connectedAt: null }
        : { connected: false },
    drive: drive
      ? { available: true, connected: !drive.requiresReconnect, email: drive.email, requiresReconnect: drive.requiresReconnect, connectedAt: drive.updatedAt }
      : { available: driveConfigured(), connected: false },
  };
}

const moveSchema = z.object({
  workspaceId: z.string().trim().min(1),
  channel: z.string().trim().min(1).max(64),
  target: z.enum(STORAGE_TARGETS),
});

const connectSchema = z.object({
  workspaceId: z.string().trim().min(1),
  region: z.enum(Object.keys(MEGA_S4_REGIONS) as [string, ...string[]], { errorMap: () => ({ message: 'Choose a MEGA S4 region' }) }),
  // S3 bucket naming rules: 3-63 characters, lowercase letters, digits, dots and hyphens.
  bucket: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Bucket names are 3-63 lowercase letters, numbers, dots or hyphens'),
  accessKeyId: z.string().trim().min(16, 'Enter the access key').max(128),
  secretAccessKey: z.string().trim().min(16, 'Enter the secret key').max(256),
});

export const objectStorageRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.get('/status', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const access = await checkAccess(userIdOf(request), workspaceId, false);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });
    const { canManage } = access;
    const shared = s3Config();
    const sharedInfo = shared ? { bucket: shared.bucket, endpoint: process.env.S3_ENDPOINT ? new URL(process.env.S3_ENDPOINT).host : 'Amazon S3' } : null;

    const own = await getWorkspaceStorageInfo(workspaceId);
    if (own) {
      const config = await getWorkspaceStorage(workspaceId);
      const usable = config === 'unreadable' ? false : config ? await reachable(config) : false;
      return reply.send({ provider: 'OWN', canManage, ...own, reachable: usable, requiresReconnect: config === 'unreadable', shared: sharedInfo });
    }
    if (shared) return reply.send({ provider: 'SHARED', canManage, ...sharedInfo, reachable: await reachable(shared) });
    return reply.send({ provider: 'LOCAL', canManage });
  });

  // The keys are tried against MEGA S4, so attempts are rate limited like a sign-in.
  fastify.post(
    '/connect',
    { preHandler: [fastify.authenticate], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const parsed = connectSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: parsed.error.issues[0]?.message || 'Invalid storage settings' });
      const { workspaceId, region, bucket, accessKeyId, secretAccessKey } = parsed.data;
      const userId = userIdOf(request);
      const access = await checkAccess(userId, workspaceId, true);
      if ('error' in access) return reply.status(access.status).send({ error: access.error });

      const problem = await checkStorageAccess(region, bucket, { accessKeyId, secretAccessKey });
      if (problem) {
        audit(request, { action: 'storage.connect', outcome: 'failure', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId, metadata: { region, bucket, reason: problem } });
        return reply.status(400).send({ error: problem });
      }

      await saveWorkspaceStorage(workspaceId, region, bucket, { accessKeyId, secretAccessKey });
      audit(request, { action: 'storage.connect', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId, metadata: { region, bucket } });
      return reply.send({ connected: true, region, bucket });
    },
  );

  fastify.delete('/disconnect', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const userId = userIdOf(request);
    const access = await checkAccess(userId, workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    await removeWorkspaceStorage(workspaceId);
    audit(request, { action: 'storage.disconnect', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId });
    return reply.send({ success: true });
  });

  // The board: every public and private channel (direct messages as one card) and where its uploads go.
  fastify.get('/board', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const access = await checkAccess(userIdOf(request), workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    const [channels, hasDirectMessages, targets, connections, videos] = await Promise.all([
      prisma.channel.findMany({
        where: { workspaceId, type: { in: ['PUBLIC', 'PRIVATE'] } },
        select: { id: true, name: true, type: true },
        orderBy: { name: 'asc' },
      }),
      prisma.channel.count({ where: { workspaceId, type: { in: ['DIRECT', 'GROUP_DIRECT'] } } }),
      getChannelTargets(workspaceId),
      storageConnections(workspaceId),
      videoLibraryTarget(workspaceId).then((target) => videoLibraryStatus(workspaceId, target)),
    ]);
    type Card = { id: string; name: string; kind: string; target: string; videos?: Awaited<ReturnType<typeof videoLibraryStatus>> };
    const cards: Card[] = channels.map((c) => ({ id: c.id, name: c.name, kind: c.type === 'PRIVATE' ? 'private' : 'public', target: targets[c.id] ?? 'server' }));
    if (hasDirectMessages) cards.push({ id: DIRECT_MESSAGES, name: 'Direct messages', kind: 'direct', target: targets[DIRECT_MESSAGES] ?? 'server' });
    // Every recording, as one card: shown once there are videos (or after the library was moved somewhere).
    const videoTarget = targets[VIDEO_LIBRARY] ?? 'server';
    if (videos.count > 0 || videoTarget !== 'server') {
      cards.push({ id: VIDEO_LIBRARY, name: 'Video Library', kind: 'videos', target: videoTarget, videos });
    }

    return reply.send({ channels: cards, ...connections });
  });

  fastify.put('/channels', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const parsed = moveSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Choose a channel and where its files go' });
    const { workspaceId, channel, target } = parsed.data;
    const userId = userIdOf(request);
    const access = await checkAccess(userId, workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    if (channel !== DIRECT_MESSAGES && channel !== VIDEO_LIBRARY) {
      const found = await prisma.channel.findFirst({ where: { id: channel, workspaceId, type: { in: ['PUBLIC', 'PRIVATE'] } }, select: { id: true } });
      if (!found) return reply.status(404).send({ error: 'Channel not found' });
    }
    // A channel can only be moved to storage that is connected.
    if (!(await isStorageConnected(workspaceId, target))) {
      return reply.status(409).send({ error: `Connect ${STORAGE_NAMES[target]} first`, code: 'STORAGE_NOT_CONNECTED' });
    }
    if (channel === VIDEO_LIBRARY) {
      // Every video moves (new recordings go there too). Dropping it again where it is retries the ones left behind.
      if (isVideoLibraryMoving(workspaceId)) {
        return reply.status(409).send({ error: 'The videos are still being moved. Try again when that finishes.' });
      }
      // Saved first, so a recording finished meanwhile already goes to the new place.
      await setChannelTarget(workspaceId, channel, target);
      moveVideoLibrary(workspaceId, target, fastify.io);
      audit(request, { action: 'storage.video_library_move', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId, metadata: { target } });
      return reply.send({ channel, target, videos: await videoLibraryStatus(workspaceId, target) });
    }
    await setChannelTarget(workspaceId, channel, target);
    audit(request, { action: 'storage.channel_move', actorId: userId, workspaceId, targetType: 'channel', targetId: channel, metadata: { target } });
    return reply.send({ channel, target });
  });

  fastify.post('/drive/connect', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.body as any)?.workspaceId || '').trim();
    const userId = userIdOf(request);
    const access = await checkAccess(userId, workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });
    if (!driveConfigured()) return reply.status(400).send({ error: 'Google sign-in is not set up on this server (GOOGLE_CLIENT_ID).' });
    return reply.send({ url: driveConnectUrl(workspaceId, userId) });
  });

  fastify.delete('/drive/disconnect', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const userId = userIdOf(request);
    const access = await checkAccess(userId, workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });
    await removeWorkspaceDrive(workspaceId);
    audit(request, { action: 'storage.drive_disconnect', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId });
    return reply.send({ success: true });
  });
};

/**
 * Google's redirect after an admin chose an account for the workspace's Drive. The sealed state says which workspace
 * and admin the link was made for; the admin's rights are checked again before anything is saved. Ends on the Media
 * Management page either way.
 */
export async function finishDriveCallback(request: FastifyRequest, reply: FastifyReply) {
  const { code, state, error } = request.query as { code?: string; state?: string; error?: string };
  const back = (result: string) =>
    reply.redirect(`${process.env.CLIENT_URL || 'http://localhost:3000'}/app?view=org-control&subview=media&drive=${result}`);

  const target = state ? readConnectState(state) : null;
  if (!target) return back('expired');
  if (error || !code) return back('cancelled');
  const access = await checkAccess(target.userId, target.workspaceId, true);
  if ('error' in access) return back('denied');

  try {
    const { email, refreshToken } = await finishDriveConnect(code);
    await saveWorkspaceDrive(target.workspaceId, email, refreshToken);
    audit(request, { action: 'storage.drive_connect', actorId: target.userId, workspaceId: target.workspaceId, targetType: 'workspace', targetId: target.workspaceId });
    return back('connected');
  } catch (err: any) {
    console.error('Google Drive connect failed:', err?.message);
    return back('failed');
  }
}
