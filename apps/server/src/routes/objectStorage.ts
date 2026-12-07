import { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HeadBucketCommand } from '@aws-sdk/client-s3';
import { getWorkspaceAccess } from '../services/permissions.js';
import { audit } from '../services/audit.js';
import { s3Config } from '../services/s3Storage.js';
import {
  MEGA_S4_REGIONS,
  checkStorageAccess,
  getWorkspaceStorage,
  getWorkspaceStorageInfo,
  removeWorkspaceStorage,
  saveWorkspaceStorage,
} from '../services/workspaceStorage.js';

// Where a workspace's uploaded files are stored (see services/s3Storage.ts and services/workspaceStorage.ts):
//   GET    /api/storage/status?workspaceId=      members: own MEGA S4 account, the shared bucket, or this server
//   POST   /api/storage/connect                  owners/admins: connect (or replace) the workspace's own MEGA S4 account
//   DELETE /api/storage/disconnect?workspaceId=  owners/admins: disconnect it (back to the shared bucket / server)
// Responses name the bucket and region only, never keys.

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
};
