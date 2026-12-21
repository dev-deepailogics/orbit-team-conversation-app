import { FastifyInstance, FastifyPluginAsync, FastifyReply } from 'fastify';
import { Prisma, prisma } from '@orbit/db';
import { z } from 'zod';
import { audit } from '../services/audit.js';
import { getWorkspaceAccess, WorkspaceAccess } from '../services/permissions.js';
import { GROUP_HANDLE_PATTERN, RESERVED_GROUP_HANDLES, slugifyGroupHandle } from '../services/mentionParser.js';

/** Sent to a workspace's room when its groups change, so open composers and pickers refetch. Carries no data. */
export const USER_GROUPS_CHANGED = 'user_groups:changed';

const MAX_MEMBERS = 1000;

const nameSchema = z.string().trim().min(1, 'A group needs a name').max(50, 'Group names are at most 50 characters');
const descriptionSchema = z.string().trim().max(200, 'Descriptions are at most 200 characters');
const memberIdsSchema = z
  .array(z.string().min(1))
  .max(MAX_MEMBERS, `A group has at most ${MAX_MEMBERS} members`)
  .transform((ids) => [...new Set(ids)]);

const createSchema = z.object({
  name: nameSchema,
  // Defaults to the name ("Sales Team" -> sales-team). Fixed afterwards: old messages mention it.
  handle: z.string().trim().toLowerCase().optional(),
  description: descriptionSchema.optional(),
  memberIds: memberIdsSchema.default([]),
});

// No handle here on purpose: renaming it would silently break every old @mention of the group.
const updateSchema = z
  .object({
    name: nameSchema.optional(),
    description: descriptionSchema.nullable().optional(),
    memberIds: memberIdsSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined || v.memberIds !== undefined, {
    message: 'Nothing to update',
  });

const groupSelect = {
  id: true,
  workspaceId: true,
  name: true,
  handle: true,
  description: true,
  createdAt: true,
  updatedAt: true,
  members: { select: { userId: true } },
} satisfies Prisma.UserGroupSelect;

type GroupRow = Prisma.UserGroupGetPayload<{ select: typeof groupSelect }>;

const toView = ({ members, ...group }: GroupRow) => ({ ...group, memberIds: members.map((m) => m.userId) });

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

export const userGroupRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  const notifyChanged = (workspaceId: string) => {
    fastify.io?.to(`workspace:${workspaceId}`).emit(USER_GROUPS_CHANGED, { workspaceId });
  };

  /** Members (and super admins) may read groups; only people who manage members may change them. */
  const authorize = async (
    request: { user: unknown },
    workspaceId: string,
    reply: FastifyReply,
    mode: 'read' | 'manage',
  ): Promise<WorkspaceAccess | null> => {
    const access = await getWorkspaceAccess((request.user as { id: string }).id, workspaceId);
    if (mode === 'manage' ? !access.can('manageMembers') : !access.isMember && access.systemRole !== 'SUPER_ADMIN') {
      reply
        .status(403)
        .send({ error: mode === 'manage' ? 'Only workspace administrators can manage user groups' : 'You are not a member of this workspace' });
      return null;
    }
    return access;
  };

  /** Every id must be a current, non-guest member of the workspace. Replies 400 and returns false otherwise. */
  const membersAreValid = async (workspaceId: string, userIds: string[], reply: FastifyReply) => {
    if (userIds.length === 0) return true;
    const count = await prisma.workspaceMember.count({
      where: { workspaceId, userId: { in: userIds }, role: { not: 'GUEST' } },
    });
    if (count === userIds.length) return true;
    reply.status(400).send({ error: 'Everyone in a group must be a member of this workspace (guests can’t be in groups)' });
    return false;
  };

  const nameTaken = async (workspaceId: string, name: string, exceptGroupId?: string) =>
    !!(await prisma.userGroup.findFirst({
      where: { workspaceId, name: { equals: name, mode: 'insensitive' }, ...(exceptGroupId ? { id: { not: exceptGroupId } } : {}) },
      select: { id: true },
    }));

  /** `@handle` must not already mean a person: someone's username, or a one-word display name, would be notified too. */
  const handleNamesAPerson = async (workspaceId: string, handle: string) =>
    !!(await prisma.workspaceMember.findFirst({
      where: {
        workspaceId,
        user: { OR: [{ username: { equals: handle, mode: 'insensitive' } }, { displayName: { equals: handle, mode: 'insensitive' } }] },
      },
      select: { id: true },
    }));

  fastify.get('/:workspaceId/user-groups', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const access = await authorize(request, workspaceId, reply, 'read');
    if (!access) return;
    // Guests only ever see the people they share a channel with, so a workspace-wide roster of groups isn't theirs.
    if (access.role === 'GUEST') return reply.send([]);

    const groups = await prisma.userGroup.findMany({
      where: { workspaceId },
      select: groupSelect,
      orderBy: { name: 'asc' },
    });
    return reply.send(groups.map(toView));
  });

  fastify.post('/:workspaceId/user-groups', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const callerId = (request.user as { id: string }).id;
    const access = await authorize(request, workspaceId, reply, 'manage');
    if (!access) return;

    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.errors[0].message });
    const { name, description, memberIds } = parsed.data;

    const handle = parsed.data.handle || slugifyGroupHandle(name);
    if (!GROUP_HANDLE_PATTERN.test(handle)) {
      return reply.status(400).send({
        error: parsed.data.handle
          ? 'A handle uses lowercase letters, numbers, "-" and "_" (2–32 characters, starting and ending with a letter or number)'
          : 'Add a few letters or numbers to the name so it can be mentioned as @handle',
      });
    }
    if (RESERVED_GROUP_HANDLES.includes(handle)) {
      return reply.status(400).send({ error: `@${handle} is reserved and can’t be used as a group handle` });
    }
    if (await handleNamesAPerson(workspaceId, handle)) {
      return reply.status(409).send({ error: `@${handle} is already someone’s username or name; pick another handle` });
    }
    if (await nameTaken(workspaceId, name)) {
      return reply.status(409).send({ error: `A group named "${name}" already exists` });
    }
    if (!(await membersAreValid(workspaceId, memberIds, reply))) return;

    try {
      const group = await prisma.userGroup.create({
        data: {
          workspaceId,
          name,
          handle,
          description: description || null,
          createdById: callerId,
          members: { create: memberIds.map((userId) => ({ userId })) },
        },
        select: groupSelect,
      });
      notifyChanged(workspaceId);
      audit(request, { action: 'user_group.create', actorId: callerId, workspaceId, targetType: 'user_group', targetId: group.id, metadata: { handle, members: memberIds.length } });
      return reply.status(201).send(toView(group));
    } catch (err) {
      if (isUniqueViolation(err)) return reply.status(409).send({ error: `@${handle} is already used by another group` });
      throw err;
    }
  });

  fastify.patch('/:workspaceId/user-groups/:groupId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId, groupId } = request.params as { workspaceId: string; groupId: string };
    const callerId = (request.user as { id: string }).id;
    const access = await authorize(request, workspaceId, reply, 'manage');
    if (!access) return;

    const parsed = updateSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.errors[0].message });
    const { name, description, memberIds } = parsed.data;

    const existing = await prisma.userGroup.findFirst({ where: { id: groupId, workspaceId }, select: { id: true } });
    if (!existing) return reply.status(404).send({ error: 'Group not found' });

    if (name !== undefined && (await nameTaken(workspaceId, name, groupId))) {
      return reply.status(409).send({ error: `A group named "${name}" already exists` });
    }
    if (memberIds && !(await membersAreValid(workspaceId, memberIds, reply))) return;

    // One transaction: a failure part-way must never leave the group with half its members swapped.
    const group = await prisma.$transaction(async (tx) => {
      if (memberIds) {
        await tx.userGroupMember.deleteMany({ where: { groupId, userId: { notIn: memberIds } } });
        await tx.userGroupMember.createMany({ data: memberIds.map((userId) => ({ groupId, userId })), skipDuplicates: true });
      }
      return tx.userGroup.update({
        where: { id: groupId },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(description !== undefined ? { description: description || null } : {}),
        },
        select: groupSelect,
      });
    });

    notifyChanged(workspaceId);
    audit(request, {
      action: 'user_group.update',
      actorId: callerId,
      workspaceId,
      targetType: 'user_group',
      targetId: groupId,
      metadata: { renamed: name !== undefined, members: memberIds?.length },
    });
    return reply.send(toView(group));
  });

  fastify.delete('/:workspaceId/user-groups/:groupId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId, groupId } = request.params as { workspaceId: string; groupId: string };
    const access = await authorize(request, workspaceId, reply, 'manage');
    if (!access) return;

    const { count } = await prisma.userGroup.deleteMany({ where: { id: groupId, workspaceId } });
    if (count === 0) return reply.status(404).send({ error: 'Group not found' });

    notifyChanged(workspaceId);
    audit(request, { action: 'user_group.delete', actorId: (request.user as { id: string }).id, workspaceId, targetType: 'user_group', targetId: groupId });
    return reply.send({ success: true });
  });
};
