import { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '@orbit/db';
import { getWorkspaceAccess } from '../services/permissions.js';
import { audit } from '../services/audit.js';
import {
  getWorkspaceMega,
  loginToMega,
  removeMegaConnection,
  saveMegaConnection,
} from '../services/megaAuth.js';

// A workspace's MEGA account: while attached, the workspace's chat files are saved in it (see services/storage.ts).
//   GET    /api/mega/status?workspaceId=      members: is it attached, by whom, how full
//   POST   /api/mega/connect                  owners/admins: attach (or replace) with email + password (+ 2FA code)
//   DELETE /api/mega/disconnect?workspaceId=  owners/admins: detach

const userIdOf = (request: FastifyRequest) => (request.user as { id: string }).id;

/** Workspace members may see the attachment; only owners/admins may change it. */
async function checkWorkspaceAccess(
  userId: string,
  workspaceId: string,
  manage: boolean
): Promise<{ canManage: boolean } | { error: string; status: number }> {
  if (!workspaceId) return { error: 'Workspace ID missing', status: 400 };
  const access = await getWorkspaceAccess(userId, workspaceId);
  if (!access.isMember && access.systemRole !== 'SUPER_ADMIN') {
    return { error: 'You are not a member of this workspace', status: 403 };
  }
  if (manage && !access.can('manageMembers')) {
    return { error: 'Only workspace owners and admins can manage MEGA storage', status: 403 };
  }
  return { canManage: access.can('manageMembers') };
}

const connectSchema = z.object({
  workspaceId: z.string().trim().min(1),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(1024),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'The two-factor code is 6 digits')
    .optional()
    .or(z.literal('').transform(() => undefined)),
});

export const megaRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  fastify.get('/mega/status', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const access = await checkWorkspaceAccess(userIdOf(request), workspaceId, false);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });
    const { canManage } = access;

    const [connection, workspace] = await Promise.all([
      prisma.megaConnection.findUnique({ where: { workspaceId }, select: { email: true, updatedAt: true } }),
      prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } }),
    ]);
    // What chat uploads do while cloud storage is unavailable: 'server' (default) or 'block'.
    const chatStorageFallback = (workspace?.settings as any)?.chatStorageFallback === 'block' ? 'block' : 'server';
    if (!connection) return reply.send({ connected: false, canManage, chatStorageFallback });

    const mega = await getWorkspaceMega(workspaceId);
    const base = { canManage, chatStorageFallback, email: connection.email, updatedAt: connection.updatedAt.toISOString() };
    if ('error' in mega) {
      return reply.send({ ...base, connected: false, attached: true, error: mega.error, code: mega.code, requiresReconnect: !!mega.requiresReconnect });
    }
    const account = await mega.storage.getAccountInfo().catch(() => null);
    return reply.send({
      ...base,
      connected: true,
      attached: true,
      spaceUsed: account?.spaceUsed ?? null,
      spaceTotal: account?.spaceTotal ?? null,
    });
  });

  // Sign-in attempts go to MEGA with a password, so they are rate limited like Orbit's own login.
  fastify.post(
    '/mega/connect',
    { preHandler: [fastify.authenticate], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const parsed = connectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message || 'Email and password are required' });
      }
      const { workspaceId, email, password, code } = parsed.data;
      const userId = userIdOf(request);
      const access = await checkWorkspaceAccess(userId, workspaceId, true);
      if ('error' in access) return reply.status(access.status).send({ error: access.error });

      const result = await loginToMega(email, password, code);
      if (!('session' in result)) {
        audit(request, { action: 'storage.mega_connect', outcome: 'failure', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId, metadata: { email, reason: result.code } });
        return reply.status(result.status).send({ error: result.error, code: result.code });
      }

      await saveMegaConnection(workspaceId, result.session);
      audit(request, { action: 'storage.mega_connect', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId, metadata: { email: result.session.email } });
      return reply.send({ connected: true, email: result.session.email });
    }
  );

  fastify.delete('/mega/disconnect', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const workspaceId = String((request.query as any)?.workspaceId || '').trim();
    const userId = userIdOf(request);
    const access = await checkWorkspaceAccess(userId, workspaceId, true);
    if ('error' in access) return reply.status(access.status).send({ error: access.error });

    await removeMegaConnection(workspaceId);
    audit(request, { action: 'storage.mega_disconnect', actorId: userId, workspaceId, targetType: 'workspace', targetId: workspaceId });
    return reply.send({ success: true });
  });
};
