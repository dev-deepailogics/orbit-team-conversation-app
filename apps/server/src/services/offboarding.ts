import type { FastifyRequest } from 'fastify';
import type { Server } from 'socket.io';
import { Prisma, prisma } from '@orbit/db';
import { audit } from './audit.js';
import { LiveKitService } from './livekit.js';
import { availabilityViewersRoom, workspaceGuestsRoom } from './permissions.js';
import { revokeAllForUser } from './tokens.js';

/**
 * Offboarding: making someone vanish from Orbit.
 *
 * Membership rows are the roster every list, mention, picker, report and permission check reads, so removing them is what
 * makes a person disappear everywhere without a status filter in each of those queries. Message history is kept (authors
 * stay readable) and so are their 1:1 DMs, which the other person keeps as read-only history.
 *
 *  - removeFromWorkspace(): one workspace (a workspace admin removes someone). The account stays usable elsewhere.
 *  - offboardUser():        the whole account (inactive / left): every workspace, plus login, sessions, devices and mail.
 *  - reactivateUser():      login only. Access is restored by re-adding the person, never by resurrecting stale roles.
 *
 * Both removals are idempotent: running one twice, or on someone already gone, changes nothing the second time.
 */

type Tx = Prisma.TransactionClient;

export class OffboardingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const sameUser = (entry: unknown, userId: string) =>
  entry === userId ||
  (!!entry && typeof entry === 'object' && ['uid', 'id', 'userId'].some((k) => (entry as Record<string, unknown>)[k] === userId));

/** A JSON list of people ({ uid } objects or plain ids) without `userId`; null when nothing needed removing. */
const withoutUser = (list: unknown, userId: string): Prisma.InputJsonValue | null => {
  if (!Array.isArray(list)) return null;
  const kept = list.filter((e) => !sameUser(e, userId));
  return kept.length === list.length ? null : (kept as Prisma.InputJsonValue);
};

interface Purged {
  /** Workspaces the person really was in (the rest were already clean). */
  workspaceIds: string[];
  /** Channels they were taken out of, so their live sockets can be taken out of those rooms too. */
  channelIds: string[];
  /** Previous role per workspace, for the audit trail. */
  roles: Record<string, string>;
}

/** Everything that ties `userId` to the given workspaces, in the caller's transaction. */
async function purgeWorkspaceAccess(tx: Tx, userId: string, workspaceIds: string[]): Promise<Purged> {
  const memberships = await tx.workspaceMember.findMany({
    where: { userId, workspaceId: { in: workspaceIds } },
    select: { workspaceId: true, role: true },
  });
  const leaving = [...new Set([...memberships.map((m) => m.workspaceId), ...workspaceIds])];
  const inWorkspace = { in: leaving };

  // Channels and groups. 1:1 DMs are kept (history), like the original member-removal did.
  const channelRows = await tx.channelMember.findMany({
    where: { userId, channel: { workspaceId: inWorkspace, type: { not: 'DIRECT' } } },
    select: { channelId: true },
  });
  const channelIds = channelRows.map((c) => c.channelId);
  await tx.channelMember.deleteMany({ where: { userId, channelId: { in: channelIds } } });
  await tx.userGroupMember.deleteMany({ where: { userId, group: { workspaceId: inWorkspace } } });
  await tx.projectMemberRole.deleteMany({ where: { userId, project: { workspaceId: inWorkspace } } });

  // Work: open tickets lose them as assignee (finished ones keep it as history); they stop watching anything.
  const openTickets = { project: { workspaceId: inWorkspace }, column: { category: { not: 'DONE' as const } } };
  await tx.ticket.updateMany({ where: { ...openTickets, assigneeId: userId }, data: { assigneeId: null } });
  const multiAssigned = await tx.ticket.findMany({
    where: { ...openTickets, assignees: { array_contains: [{ uid: userId }] } },
    select: { id: true, assignees: true },
  });
  const watched = await tx.ticket.findMany({
    where: { project: { workspaceId: inWorkspace }, watchers: { array_contains: [userId] } },
    select: { id: true, watchers: true },
  });
  for (const t of multiAssigned) {
    const assignees = withoutUser(t.assignees, userId);
    if (assignees) await tx.ticket.update({ where: { id: t.id }, data: { assignees } });
  }
  for (const t of watched) {
    const watchers = withoutUser(t.watchers, userId);
    if (watchers) await tx.ticket.update({ where: { id: t.id }, data: { watchers } });
  }
  // The project's own people lists (assigned employees / managers).
  const projects = await tx.project.findMany({
    where: { workspaceId: inWorkspace },
    select: { id: true, assignedEmployees: true, selectedManagers: true },
  });
  for (const p of projects) {
    const assignedEmployees = withoutUser(p.assignedEmployees, userId);
    const selectedManagers = withoutUser(p.selectedManagers, userId);
    if (assignedEmployees || selectedManagers) {
      await tx.project.update({
        where: { id: p.id },
        data: { ...(assignedEmployees && { assignedEmployees }), ...(selectedManagers && { selectedManagers }) },
      });
    }
  }

  // Integrations they created stop acting in their name: bots are switched off, webhooks pass to the workspace owner.
  await tx.botApp.updateMany({ where: { createdById: userId, workspaceId: inWorkspace, isActive: true }, data: { isActive: false } });
  const owners = await tx.workspace.findMany({ where: { id: inWorkspace }, select: { id: true, ownerId: true } });
  for (const w of owners) {
    if (w.ownerId !== userId) {
      await tx.webhook.updateMany({ where: { createdById: userId, workspaceId: w.id }, data: { createdById: w.ownerId } });
    }
  }

  // The roster row goes last: it is what every access check reads.
  await tx.workspaceMember.deleteMany({ where: { userId, workspaceId: inWorkspace } });

  return {
    workspaceIds: memberships.map((m) => m.workspaceId),
    channelIds,
    roles: Object.fromEntries(memberships.map((m) => [m.workspaceId, m.role])),
  };
}

/** Hands a workspace to its best remaining member (admins first, then longest-serving). Null when nobody is eligible. */
async function transferOwnership(tx: Tx, workspaceId: string, leavingId: string, preferredId?: string): Promise<string | null> {
  const eligible = { workspaceId, userId: { not: leavingId }, role: { not: 'GUEST' as const }, user: { disabled: false, isActive: true } };
  const successor = preferredId
    ? await tx.workspaceMember.findFirst({ where: { ...eligible, userId: preferredId } })
    : await tx.workspaceMember.findFirst({ where: eligible, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] });
  if (!successor) {
    if (preferredId) throw new OffboardingError('The new owner must be an active, non-guest member of that workspace');
    return null;
  }
  await tx.workspace.update({ where: { id: workspaceId }, data: { ownerId: successor.userId } });
  await tx.workspaceMember.update({ where: { id: successor.id }, data: { role: 'OWNER' } });
  return successor.userId;
}

/** Takes a person's live sockets out of the rooms that feed them workspace and channel events. */
function dropFromRooms(io: Server | undefined, userId: string, purged: Purged) {
  if (!io) return;
  const rooms = [
    ...purged.workspaceIds.flatMap((w) => [`workspace:${w}`, availabilityViewersRoom(w), workspaceGuestsRoom(w)]),
    ...purged.channelIds.map((c) => `channel:${c}`),
  ];
  if (rooms.length) io.in(`user:${userId}`).socketsLeave(rooms);
}

/** Removes them from calls running in the given workspaces; a call whose host leaves with nobody else in it is closed. */
async function leaveHuddles(userId: string, workspaceIds: string[]) {
  const huddles = await prisma.huddle.findMany({ where: { workspaceId: { in: workspaceIds }, isActive: true }, select: { id: true, channelId: true, hostUserId: true } });
  for (const h of huddles) {
    const room = `orbit-huddle-${h.channelId}`;
    try {
      await LiveKitService.removeParticipant(room, userId);
    } catch {
      /* not in the call, or media server unreachable: nothing to remove */
    }
    if (h.hostUserId === userId) {
      const others = await LiveKitService.listParticipants(room);
      if (others.length === 0) {
        await prisma.huddle.update({ where: { id: h.id }, data: { isActive: false, endedAt: new Date() } });
      }
    }
  }
}

interface Context {
  request?: FastifyRequest | null;
  io?: Server;
  actorId: string | null;
}

function announce(io: Server | undefined, userId: string, purged: Purged) {
  if (!io) return;
  for (const workspaceId of purged.workspaceIds) {
    io.to(`user:${userId}`).emit('workspace:kicked', { workspaceId, message: 'You have been removed from this workspace by an administrator.' });
    io.to(`workspace:${workspaceId}`).emit('workspace:member_removed', { workspaceId, userId });
  }
}

/** Removes one person from one workspace. The workspace owner can't be removed: transfer ownership first. */
export async function removeFromWorkspace(userId: string, workspaceId: string, ctx: Context) {
  const purged = await prisma.$transaction(async (tx) => {
    const ws = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { ownerId: true } });
    if (ws?.ownerId === userId) throw new OffboardingError('Cannot remove the workspace owner');
    return purgeWorkspaceAccess(tx, userId, [workspaceId]);
  });
  dropFromRooms(ctx.io, userId, purged);
  announce(ctx.io, userId, purged);
  await leaveHuddles(userId, [workspaceId]).catch((err) => console.error('Leaving huddles failed', err));
  audit(ctx.request, { action: 'workspace.member_remove', actorId: ctx.actorId, workspaceId, targetType: 'user', targetId: userId, metadata: { previousRole: purged.roles[workspaceId] ?? null } });
  return purged;
}

export interface OffboardResult {
  workspaceIds: string[];
  /** Workspaces that had no one eligible to take over, so they still list the departed person as owner. */
  orphanedWorkspaceIds: string[];
  transferredWorkspaceIds: string[];
}

/** Makes an account inactive and removes it from every workspace. `transferOwnershipTo` applies to every owned workspace. */
export async function offboardUser(userId: string, ctx: Context, opts: { transferOwnershipTo?: string } = {}): Promise<OffboardResult> {
  const transferred: string[] = [];
  const orphaned: string[] = [];

  const purged = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new OffboardingError('User not found', 404);

    const owned = await tx.workspace.findMany({ where: { ownerId: userId }, select: { id: true } });
    for (const { id } of owned) {
      const successor = await transferOwnership(tx, id, userId, opts.transferOwnershipTo);
      (successor ? transferred : orphaned).push(id);
    }

    const all = await tx.workspaceMember.findMany({ where: { userId }, select: { workspaceId: true } });
    const result = await purgeWorkspaceAccess(tx, userId, all.map((m) => m.workspaceId));

    await tx.user.update({
      where: { id: userId },
      data: { disabled: true, isActive: false, status: 'OFFLINE', usersCollectionFlags: { disabled: true, isActive: false } },
    });
    // No push to a phone or browser they may still hold, and no mailbox sync with stored credentials.
    await tx.pushSubscription.deleteMany({ where: { userId } });
    await tx.deviceToken.deleteMany({ where: { userId } });
    await tx.mailAccount.updateMany({ where: { userId }, data: { status: 'DISABLED', encryptedCredentials: '' } });
    // Close an open check-in so attendance doesn't keep counting hours.
    const now = new Date();
    const open = await tx.userAvailability.findMany({ where: { userId, offTime: null, isAvailable: true }, include: { breaks: true } });
    for (const rec of open) {
      const breakMinutes = rec.breaks.reduce((sum, b) => sum + (b.breakDurationMinutes || 0), 0);
      const elapsed = Math.max(0, Math.round((now.getTime() - rec.availableTime.getTime()) / 60000));
      await tx.userAvailability.update({
        where: { id: rec.id },
        data: { offTime: now, isAvailable: false, isOnBreak: false, totalWorkingMinutes: Math.max(0, elapsed - breakMinutes) },
      });
    }
    return result;
  });

  await revokeAllForUser(userId);
  if (ctx.io) {
    dropFromRooms(ctx.io, userId, purged);
    announce(ctx.io, userId, purged);
    ctx.io.to(`user:${userId}`).emit('account:deactivated', { message: 'Your account has been deactivated by an administrator.' });
    for (const s of await ctx.io.in(`user:${userId}`).fetchSockets()) s.disconnect(true);
    // Their presence dot goes grey for the people they leave behind.
    for (const workspaceId of purged.workspaceIds) {
      ctx.io.to(`workspace:${workspaceId}`).emit('user:status_change', { userId, status: 'OFFLINE' });
    }
  }
  await leaveHuddles(userId, purged.workspaceIds).catch((err) => console.error('Leaving huddles failed', err));
  audit(ctx.request, {
    action: 'admin.user_offboard',
    actorId: ctx.actorId,
    targetType: 'user',
    targetId: userId,
    metadata: { workspaces: purged.roles, transferred, orphaned },
  });
  return { workspaceIds: purged.workspaceIds, orphanedWorkspaceIds: orphaned, transferredWorkspaceIds: transferred };
}

/** Lets the account sign in again. It does not put them back in any workspace: an admin re-adds them. */
export async function reactivateUser(userId: string, ctx: Context) {
  const user = await prisma.user.update({
    where: { id: userId },
    data: { disabled: false, isActive: true, usersCollectionFlags: { disabled: false, isActive: true } },
    select: { id: true, email: true, username: true, displayName: true, systemRole: true, disabled: true, isActive: true },
  });
  audit(ctx.request, { action: 'admin.user_enable', actorId: ctx.actorId, targetType: 'user', targetId: userId });
  return user;
}

/**
 * Manual clean-up for accounts an admin already disabled before offboarding existed (they are still listed in
 * workspaces). Never runs on its own: offboarding is an admin action. Idempotent, and one failing account never stops
 * the rest. Run with `npm run offboard:inactive -w @orbit/server`.
 */
let reconciling = false;
export async function reconcileInactiveUsers(io?: Server, limit = 50): Promise<number> {
  if (reconciling) return 0;
  reconciling = true;
  try {
    const stale = await prisma.user.findMany({
      where: {
        OR: [{ disabled: true }, { isActive: false }],
        AND: [
          {
            OR: [
              { disabled: false },
              { isActive: true },
              { memberships: { some: {} } },
              { channelMemberships: { some: { channel: { type: { not: 'DIRECT' } } } } },
              { pushSubscriptions: { some: {} } },
              { deviceTokens: { some: {} } },
              { mailAccounts: { some: { status: { not: 'DISABLED' } } } },
              { userGroupMemberships: { some: {} } },
              { projectMemberRoles: { some: {} } },
            ],
          },
        ],
      },
      select: { id: true },
      take: limit,
    });
    let done = 0;
    for (const { id } of stale) {
      try {
        await offboardUser(id, { io, actorId: null });
        done++;
      } catch (err) {
        console.error(`Offboarding ${id} failed`, err);
      }
    }
    return done;
  } finally {
    reconciling = false;
  }
}

/** True when this person may be added anywhere: their account is active. */
export const isAccountInactive = (u: { disabled: boolean; isActive: boolean }) => u.disabled || !u.isActive;
