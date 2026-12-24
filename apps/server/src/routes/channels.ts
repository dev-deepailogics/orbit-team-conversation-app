import { FastifyInstance, FastifyPluginAsync } from "fastify";
import { prisma } from "@orbit/db";
import { SOCKET_EVENTS, type MessageSource } from "@orbit/types";
import { z } from "zod";
import { audit } from "../services/audit.js";
import { emitToPublicChannel, workspaceGuestsRoom } from "../services/permissions.js";
import { applyAttachments, attachmentInputSchema, prepareAttachments } from "../services/attachments.js";
import { deleteUnusedFiles, fileKeyFromUrl } from "../services/storedFiles.js";
import {
  ACTIVITY_CHANNEL,
  postActivity,
  sendSystemNotification,
} from "../services/systemBot.js";
import { handleMessageMentions } from "../services/mentionService.js";
import { unreadMessageSql } from "../services/unread.js";
import { sendOnce } from "../services/sendOnce.js";
import {
  generateRandomPersona,
  getOrCreateAnonProfile,
  sanitizeMessageForViewer,
  sanitizeChannelForViewer,
  emitPerViewer,
} from "../services/anonymousService.js";
import {
  quotedMessageInclude,
  verifyChannelAccess,
  verifyQuotable,
} from "../utils/security.js";
import {
  pollCreateData,
  pollFallbackContent,
  pollInclude,
  pollInputSchema,
  toPollView,
} from "../services/pollService.js";

// Jumping to an old message loads everything newer than it in one page, up to this many messages.
const MAX_JUMP_PAGE = 1000;
const JUMP_CONTEXT = 10;

// Conversations split people's messages from bots' into two tabs.
const senderWhere = (from: MessageSource | undefined) =>
  from === "bots" ? { botAppId: { not: null } } : from === "people" ? { botAppId: null } : {};

const createChannelSchema = z.object({
  name: z
    .string()
    .min(2)
    .max(50)
    .regex(/^[a-z0-9-]+$/),
  topic: z.string().optional(),
  description: z.string().optional(),
  type: z
    .enum(["PUBLIC", "PRIVATE", "DIRECT", "GROUP_DIRECT"])
    .default("PUBLIC"),
  isAnonymous: z.boolean().optional().default(false),
});

const postMessageSchema = z
  .object({
    content: z.string().optional().default(""),
    quotedMessageId: z.string().optional(),
    attachments: z.array(attachmentInputSchema).optional(),
    // A poll is a message of its own: its content is generated, and it carries no attachments or quote
    poll: pollInputSchema.optional(),
    // The sender's own id for the message it is showing as "sending"; echoed back (response and broadcast) so it can
    // swap that placeholder for the real message whichever copy arrives first. Never stored.
    clientId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  })
  .refine(
    (data) =>
      (data.content && data.content.trim().length > 0) ||
      (data.attachments && data.attachments.length > 0) ||
      !!data.quotedMessageId ||
      !!data.poll,
    {
      message:
        "Message must contain text content, an attachment, or a forwarded message",
    },
  )
  .refine((data) => !data.poll || (!data.attachments?.length && !data.quotedMessageId), {
    message: "A poll can't include attachments or a forwarded message",
  });

export const channelRoutes: FastifyPluginAsync = async (
  fastify: FastifyInstance,
) => {
  // Sends a channel object to a room. Anonymous channels are sent per viewer so the roster carries no personas
  // while each person still keeps their own membership fields.
  const emitChannel = async (room: string, event: string, channel: any, except?: string) => {
    if (!fastify.io) return;
    if (channel?.isAnonymous) {
      await emitPerViewer(fastify.io as any, room, event, (viewerId) => sanitizeChannelForViewer(channel, viewerId), except);
    } else {
      (except ? fastify.io.to(room).except(except) : fastify.io.to(room)).emit(event, channel);
    }
  };

  // Create channel in workspace
  fastify.post(
    "/workspaces/:workspaceId/channels",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { workspaceId } = request.params as { workspaceId: string };
      const userId = (request.user as { id: string }).id;

      const parseResult = createChannelSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply
          .status(400)
          .send({ error: parseResult.error.errors[0].message });
      }

      const { name, topic, description, type, isAnonymous } = parseResult.data;

      // Activity logging finds the channel by name, so the name is reserved.
      if (name === ACTIVITY_CHANNEL) {
        return reply
          .status(409)
          .send({ error: `#${ACTIVITY_CHANNEL} is a reserved channel name` });
      }

      // Verify workspace membership
      const member = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
      });

      if (!member) {
        return reply
          .status(403)
          .send({ error: "You are not a member of this workspace" });
      }

      // Channel names must be unique within the same workspace (case-insensitive, excluding DIRECT)
      const existingChannel = await prisma.channel.findFirst({
        where: {
          workspaceId,
          name: { equals: name, mode: 'insensitive' },
          type: { not: 'DIRECT' },
        },
      });

      if (existingChannel) {
        return reply.status(409).send({
          error: `A channel named "#${name}" already exists in this workspace`,
        });
      }

      const initialPersona = isAnonymous ? generateRandomPersona() : null;

      // Public channels include every current workspace member (except guests) by default;
      // new members are auto-joined to them later (see workspace member-add route).
      const memberIds =
        type === "PUBLIC"
          ? Array.from(
              new Set([
                userId,
                ...(
                  await prisma.workspaceMember.findMany({
                    where: { workspaceId, role: { not: "GUEST" } },
                    select: { userId: true },
                  })
                ).map((m) => m.userId),
              ]),
            )
          : [userId];

      const channel = await prisma.channel.create({
        data: {
          workspaceId,
          name,
          topic,
          description,
          type,
          isAnonymous: isAnonymous || false,
          createdById: userId,
          members: {
            create: memberIds.map((id) =>
              id === userId
                ? {
                    userId,
                    anonName: initialPersona?.anonName,
                    anonEmoji: initialPersona?.anonEmoji,
                  }
                : { userId: id },
            ),
          },
        },
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  displayName: true,
                  avatarUrl: true,
                  status: true,
                },
              },
            },
          },
        },
      });

      if (fastify.io) {
        if (type === "PUBLIC") {
          // Guests aren't auto-joined to public channels, so they don't hear about new ones
          await emitChannel(`workspace:${workspaceId}`, SOCKET_EVENTS.CHANNEL_NEW, channel, workspaceGuestsRoom(workspaceId));
        } else {
          fastify.io
            .to(`user:${userId}`)
            .emit(SOCKET_EVENTS.CHANNEL_NEW, sanitizeChannelForViewer(channel, userId));
        }
      }

      return reply.status(201).send(sanitizeChannelForViewer(channel, userId));
    },
  );

  // Get or Create Direct Message (DM) Channel
  fastify.post(
    "/workspaces/:workspaceId/dm",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { workspaceId } = request.params as { workspaceId: string };
      const currentUserId = (request.user as { id: string }).id;
      const { targetUserId } = request.body as { targetUserId: string };

      if (!targetUserId) {
        return reply.status(400).send({ error: "targetUserId is required" });
      }

      // Verify current user belongs to workspace
      const currentMember = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: currentUserId } },
      });
      if (!currentMember) {
        return reply
          .status(403)
          .send({ error: "You are not a member of this workspace" });
      }

      // Check if an existing 1:1 DM channel already exists between these users (including history with kicked users)
      // Skipped for self-DM: both "some" conditions would match any DM the user is in
      const existingDm =
        currentUserId === targetUserId
          ? null
          : await prisma.channel.findFirst({
              where: {
                workspaceId,
                type: "DIRECT",
                AND: [
                  { members: { some: { userId: currentUserId } } },
                  { members: { some: { userId: targetUserId } } },
                ],
              },
              include: {
                members: {
                  include: {
                    user: {
                      select: {
                        id: true,
                        username: true,
                        displayName: true,
                        avatarUrl: true,
                        status: true,
                      },
                    },
                  },
                },
              },
            });

      if (existingDm) {
        return reply.send(existingDm);
      }

      // If creating a brand new DM channel, verify target user is in this workspace
      const targetMember = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      });

      if (!targetMember) {
        return reply.status(404).send({ error: "User not found" });
      }

      // Handle self-DM (chat with yourself) vs peer-DM
      if (currentUserId === targetUserId) {
        const existingSelfDm = await prisma.channel.findFirst({
          where: {
            workspaceId,
            type: "DIRECT",
            createdById: currentUserId,
            members: {
              none: {
                userId: { not: currentUserId },
              },
            },
          },
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    displayName: true,
                    avatarUrl: true,
                    status: true,
                  },
                },
              },
            },
          },
        });

        if (existingSelfDm) {
          return reply.send(existingSelfDm);
        }

        const selfDmChannel = await prisma.channel.create({
          data: {
            workspaceId,
            name: `dm-${currentUserId.slice(0, 8)}`,
            topic: `Self Note`,
            type: "DIRECT",
            createdById: currentUserId,
            members: {
              create: [{ userId: currentUserId }],
            },
          },
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    displayName: true,
                    avatarUrl: true,
                    status: true,
                  },
                },
              },
            },
          },
        });

        return reply.status(201).send(selfDmChannel);
      }

      // Create new 1:1 DM channel
      const dmChannel = await prisma.channel.create({
        data: {
          workspaceId,
          name: `dm-${currentUserId.slice(0, 4)}-${targetUserId.slice(0, 4)}`,
          topic: `Direct message`,
          type: "DIRECT",
          createdById: currentUserId,
          members: {
            create: [{ userId: currentUserId }, { userId: targetUserId }],
          },
        },
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  displayName: true,
                  avatarUrl: true,
                  status: true,
                },
              },
            },
          },
        },
      });

      return reply.status(201).send(dmChannel);
    },
  );

  // Unread message counts per channel for the signed-in user: messages from others since lastReadAt, including thread
  // replies in threads they're part of (see unreadMessageSql).
  fastify.get(
    "/workspaces/:workspaceId/unread",
    { preHandler: [fastify.authenticate] },
    async (request) => {
      const { workspaceId } = request.params as { workspaceId: string };
      const userId = (request.user as { id: string }).id;
      const rows = await prisma.$queryRaw<
        { channelId: string; count: number }[]
      >`
      SELECT m."channelId", COUNT(*)::int AS count
      FROM "Message" m
      JOIN "ChannelMember" cm ON cm."channelId" = m."channelId" AND cm."userId" = ${userId}
      JOIN "Channel" ch ON ch.id = m."channelId" AND ch."workspaceId" = ${workspaceId}
      WHERE ${unreadMessageSql(userId)}
      GROUP BY m."channelId"`;
      return Object.fromEntries(rows.map((r) => [r.channelId, r.count]));
    },
  );

  // When each conversation the user can see last had a message (epoch ms), so the sidebar can sort by recent activity.
  // One index seek per channel on Message(channelId, createdAt) via LATERAL, rather than aggregating every message.
  fastify.get(
    "/workspaces/:workspaceId/activity",
    { preHandler: [fastify.authenticate] },
    async (request) => {
      const { workspaceId } = request.params as { workspaceId: string };
      const userId = (request.user as { id: string }).id;
      const rows = await prisma.$queryRaw<{ channelId: string; at: Date }[]>`
      SELECT ch.id AS "channelId", last."createdAt" AS at
      FROM "Channel" ch
      CROSS JOIN LATERAL (
        SELECT m."createdAt" FROM "Message" m
        WHERE m."channelId" = ch.id AND m."parentMessageId" IS NULL AND m."isDeleted" = false
        ORDER BY m."createdAt" DESC LIMIT 1
      ) last
      WHERE ch."workspaceId" = ${workspaceId}
        -- Outsiders get nothing, not even public channels' timestamps
        AND EXISTS (SELECT 1 FROM "WorkspaceMember" wm WHERE wm."workspaceId" = ${workspaceId} AND wm."userId" = ${userId})
        -- Channels they're in, plus public ones unless they're a guest
        AND (EXISTS (
          SELECT 1 FROM "ChannelMember" cm WHERE cm."channelId" = ch.id AND cm."userId" = ${userId}
        ) OR (ch.type = 'PUBLIC' AND NOT EXISTS (
          SELECT 1 FROM "WorkspaceMember" g WHERE g."workspaceId" = ${workspaceId} AND g."userId" = ${userId} AND g.role = 'GUEST'
        )))`;
      return Object.fromEntries(rows.map((r) => [r.channelId, r.at.getTime()]));
    },
  );

  fastify.post(
    "/:channelId/read",
    { preHandler: [fastify.authenticate] },
    async (request) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;
      await prisma.channelMember.updateMany({
        where: { channelId, userId },
        data: { lastReadAt: new Date() },
      });
      return { success: true };
    },
  );

  // The Bots tab was looked at: clears its badge on every device
  fastify.post(
    "/:channelId/bots-read",
    { preHandler: [fastify.authenticate] },
    async (request) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;
      await prisma.channelMember.updateMany({
        where: { channelId, userId },
        data: { botsReadAt: new Date() },
      });
      return { success: true };
    },
  );

  fastify.post(
    "/:channelId/notifications",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const parseResult = z
        .object({
          preference: z.enum(["ALL", "MENTIONS", "MUTED"]),
          // "bots": the separate setting for messages bots post here (the Bots tab)
          scope: z.enum(["messages", "bots"]).optional(),
        })
        .safeParse(request.body);
      if (!parseResult.success) {
        return reply
          .status(400)
          .send({ error: "preference must be 'ALL', 'MENTIONS', or 'MUTED'" });
      }

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;

      // A 1:1 DM has no broader audience to be singled out from, so
      // "mentions only" doesn't apply there — only to channels and group DMs.
      if (
        parseResult.data.preference === "MENTIONS" &&
        access.channel.type === "DIRECT"
      ) {
        return reply
          .status(400)
          .send({
            error: "'MENTIONS' preference is not available for direct messages",
          });
      }

      const field =
        parseResult.data.scope === "bots" ? "botNotificationPreference" : "notificationPreference";
      const { count } = await prisma.channelMember.updateMany({
        where: { channelId, userId },
        data: { [field]: parseResult.data.preference },
      });
      if (count === 0) {
        return reply
          .status(403)
          .send({ error: "You are not a member of this channel" });
      }

      return { success: true, preference: parseResult.data.preference };
    },
  );

  // Get complete details for a channel
  fastify.get(
    "/:channelId",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;

      const channel = await prisma.channel.findUnique({
        where: { id: channelId },
        include: {
          workspace: {
            select: { id: true, name: true, slug: true },
          },
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  displayName: true,
                  avatarUrl: true,
                  status: true,
                  systemRole: true,
                  email: true,
                },
              },
            },
          },
          _count: {
            select: {
              messages: true,
              attachments: true,
            },
          },
        },
      });

      if (!channel) {
        return reply.status(404).send({ error: "Channel not found" });
      }

      let myAnonProfile: { anonName: string; anonEmoji: string } | undefined;
      let sanitizedMembers = channel.members;
      let creator = null;

      if (channel.isAnonymous) {
        myAnonProfile = await getOrCreateAnonProfile(channelId, userId);
        // Real names of who is in the channel, with no link to anyone's character name.
        sanitizedMembers = sanitizeChannelForViewer(channel, userId).members;
        // In anonymous channels, creator is also anonymous
        creator = {
          id: "anonymous",
          username: "anonymous",
          displayName: "Anonymous Creator",
          email: "",
        };
      } else {
        creator = await prisma.user.findUnique({
          where: { id: channel.createdById },
          select: { id: true, username: true, displayName: true, email: true },
        });
      }

      return reply.send({
        ...channel,
        members: sanitizedMembers,
        creator,
        myAnonProfile,
      });
    },
  );

  // Update user's anonymous profile (name and emoji) in an anonymous channel
  fastify.patch(
    "/:channelId/anonymous-profile",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;

      if (!access.channel.isAnonymous) {
        return reply
          .status(400)
          .send({ error: "This channel is not an anonymous channel" });
      }

      const schema = z.object({
        anonName: z
          .string()
          .trim()
          .min(2, "Name must be at least 2 characters")
          .max(40, "Name cannot exceed 40 characters"),
        anonEmoji: z.string().trim().min(1, "Emoji is required").max(10),
      });

      const parseResult = schema.safeParse(request.body);
      if (!parseResult.success) {
        return reply
          .status(400)
          .send({ error: parseResult.error.errors[0].message });
      }

      const { anonName, anonEmoji } = parseResult.data;

      // Upsert the persona on ChannelMember
      await prisma.channelMember.upsert({
        where: { channelId_userId: { channelId, userId } },
        create: {
          channelId,
          userId,
          anonName,
          anonEmoji,
        },
        update: {
          anonName,
          anonEmoji,
        },
      });

      // Earlier messages keep the persona they were posted under; only new messages use the new one.

      return reply.send({ anonName, anonEmoji });
    },
  );

  // Get pinned messages for a channel
  fastify.get(
    "/:channelId/pins",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;

      const pinnedMessages = await prisma.message.findMany({
        where: {
          channelId,
          isPinned: true,
          isDeleted: false,
        },
        orderBy: { createdAt: "desc" },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              avatarUrl: true,
              status: true,
            },
          },
          bot: {
            select: { id: true, name: true, avatarUrl: true },
          },
          quotedMessage: quotedMessageInclude,
          attachments: {
            where: { isDeleted: false },
          },
          reactions: {
            include: {
              user: { select: { id: true, username: true, displayName: true } },
            },
          },
          _count: {
            select: { replies: true },
          },
        },
      });

      return reply.send(pinnedMessages);
    },
  );

  // Get messages for a channel (Cursor-based Chunked Pagination)
  fastify.get(
    "/:channelId/messages",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;
      const { cursor, limit = "30", until, from: fromParam } = request.query as {
        cursor?: string;
        limit?: string;
        // Jump to a message (search result, link): the first page reaches back to it, plus a little context.
        until?: string;
        // A conversation's Messages / Bots tab ("all": Messages with bots shown too). Left out (older clients): every message.
        from?: string;
      };
      let take = Math.min(Math.max(parseInt(limit, 10) || 30, 5), 100);
      let from: MessageSource | undefined =
        fromParam === "people" || fromParam === "bots" || fromParam === "all" ? fromParam : undefined;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;

      if (until && !cursor) {
        const target = await prisma.message.findFirst({
          where: { id: until, channelId, parentMessageId: null },
          select: { createdAt: true, botAppId: true },
        });
        if (target) {
          // Jumping lands on the tab the message is in (any message is in "all"); `from` in the response says which.
          if (from && from !== "all") from = target.botAppId ? "bots" : "people";
          const newer = await prisma.message.count({
            where: { channelId, parentMessageId: null, ...senderWhere(from), createdAt: { gte: target.createdAt } },
          });
          // Past the cap the target isn't in the page; the client says it couldn't jump there.
          take = Math.max(take, Math.min(newer + JUMP_CONTEXT, MAX_JUMP_PAGE));
        }
      }

      // Fetch take + 1 to detect if older messages exist
      const rawMessages = await prisma.message.findMany({
        where: {
          channelId,
          parentMessageId: null, // Root channel messages only
          ...senderWhere(from),
        },
        take: take + 1,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: { createdAt: "desc" },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              avatarUrl: true,
              status: true,
            },
          },
          quotedMessage: quotedMessageInclude,
          bot: true,
          attachments: true,
          reactions: {
            include: {
              user: {
                select: { id: true, username: true, displayName: true },
              },
            },
          },
          poll: pollInclude,
          _count: {
            select: {
              replies: true,
            },
          },
        },
      });

      const hasMore = rawMessages.length > take;
      const chunk = hasMore ? rawMessages.slice(0, take) : rawMessages;
      const nextCursor =
        hasMore && chunk.length > 0 ? chunk[chunk.length - 1].id : null;

      // Format response and reverse to chronological order (oldest to newest)
      const isAnon = access.channel.isAnonymous;
      const formatted = chunk
        .map((m) => {
          const withCount = {
            ...m,
            replyCount: m._count.replies,
          };
          return sanitizeMessageForViewer(withCount, userId, isAnon);
        })
        .reverse();

      // The Messages tab's latest page also brings the Bots tab's badge: bot messages since this member last looked there
      const member =
        from === "people" && !cursor
          ? await prisma.channelMember.findUnique({
              where: { channelId_userId: { channelId, userId } },
              select: { botsReadAt: true },
            })
          : null;
      const botsUnread = member
        ? await prisma.message.count({
            where: { channelId, parentMessageId: null, ...senderWhere("bots"), createdAt: { gt: member.botsReadAt } },
          })
        : undefined;

      return reply.send({
        messages: formatted,
        hasMore,
        nextCursor,
        from,
        botsUnread,
      });
    },
  );

  // Add Members to Channel
  fastify.post(
    "/:channelId/members",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const body = (request.body ?? {}) as { userIds?: unknown; groupIds?: unknown };
      const currentUserId = (request.user as { id: string }).id;

      const asIds = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []);
      const requestedUserIds = asIds(body.userIds);
      const groupIds = asIds(body.groupIds);

      if (requestedUserIds.length === 0 && groupIds.length === 0) {
        return reply.status(400).send({ error: "userIds array is required" });
      }

      const access = await verifyChannelAccess(currentUserId, channelId, reply);
      if (!access) return;
      const channel = access.channel;

      // A user group stands for its current members (only groups of this channel's workspace count).
      const groupMembers = groupIds.length
        ? await prisma.userGroupMember.findMany({
            where: { groupId: { in: groupIds }, group: { workspaceId: channel.workspaceId } },
            select: { userId: true },
          })
        : [];
      const userIds = [...new Set([...requestedUserIds, ...groupMembers.map((m) => m.userId)])];

      // Verify all candidate userIds are members of this workspace
      const validMembers = await prisma.workspaceMember.findMany({
        where: {
          workspaceId: channel.workspaceId,
          userId: { in: userIds },
        },
        select: { userId: true },
      });

      const validUserIds = validMembers.map((m) => m.userId);
      if (validUserIds.length === 0) {
        return reply
          .status(400)
          .send({
            error: requestedUserIds.length
              ? "Selected users must belong to this workspace"
              : "The selected groups have no members to add",
          });
      }

      // Only people who weren't in the channel yet are welcomed (adding a whole group often includes some who are).
      const alreadyIn = new Set(
        (
          await prisma.channelMember.findMany({
            where: { channelId, userId: { in: validUserIds } },
            select: { userId: true },
          })
        ).map((m) => m.userId),
      );
      const addedIds = validUserIds.filter((id) => !alreadyIn.has(id));

      // Add each verified user to channel
      for (const uId of validUserIds) {
        if (channel.isAnonymous) {
          await getOrCreateAnonProfile(channelId, uId);
        } else {
          await prisma.channelMember.upsert({
            where: {
              channelId_userId: {
                channelId,
                userId: uId,
              },
            },
            create: {
              channelId,
              userId: uId,
            },
            update: {},
          });
        }
      }

      const updatedChannel = await prisma.channel.findUnique({
        where: { id: channelId },
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  displayName: true,
                  avatarUrl: true,
                  status: true,
                },
              },
            },
          },
        },
      });

      if (fastify.io && updatedChannel) {
        for (const uId of addedIds) {
          fastify.io
            .to(`user:${uId}`)
            .emit(SOCKET_EVENTS.CHANNEL_NEW, sanitizeChannelForViewer(updatedChannel, uId));
        }

        if (!channel.isAnonymous) {
          fastify.io
            .to(`channel:${channelId}`)
            .emit("channel:updated", updatedChannel);

          // Post system notification from default Orbit Bot (strictly for non-anonymous channels)
          try {
            const inviter = await prisma.user.findUnique({
              where: { id: currentUserId },
              select: { displayName: true, username: true },
            });
            const addedUsers = await prisma.user.findMany({
              where: { id: { in: addedIds } },
              select: { displayName: true, username: true },
            });
            const inviterName =
              inviter?.displayName || inviter?.username || "Someone";
            const addedNames = addedUsers
              .map((u) => u.displayName || u.username)
              .join(", ");
            if (addedIds.length > 0) {
              await sendSystemNotification({
                workspaceId: channel.workspaceId,
                channelId,
                content: `🎉 **${inviterName}** added **${addedNames}** to #${channel.name}.`,
                io: fastify.io,
              });
            }
          } catch (botErr) {
            fastify.log.error(
              botErr,
              "Failed to send channel member addition notification",
            );
          }
        } else {
          // Anonymous channel: everyone gets the roster of real names with no personas attached.
          await emitChannel(`channel:${channelId}`, "channel:updated", updatedChannel);
        }
      }

      return reply.send(updatedChannel ? sanitizeChannelForViewer(updatedChannel, currentUserId) : updatedChannel);
    },
  );

  // Send message in channel
  fastify.post(
    "/:channelId/messages",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const parseResult = postMessageSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply
          .status(400)
          .send({ error: parseResult.error.errors[0].message });
      }

      const { content, attachments, quotedMessageId, poll, clientId } = parseResult.data;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;
      const channel = access.channel;
      // Quoting a message from another channel is how forwarding works
      const quoted = quotedMessageId
        ? await verifyQuotable(userId, quotedMessageId, channelId, reply)
        : null;
      if (quotedMessageId && !quoted) return;
      // A forward is a copy, so it outlives the original being edited or deleted. The quote link only says who wrote it
      // and where; the note, if any, is sent by the client as its own message.
      const isForward = !!quoted && quoted.channelId !== channelId;

      // Files the client names must be its own uploads. Checked now, before anything is created.
      const prepared = isForward ? null : await prepareAttachments(userId, channel.workspaceId, attachments);
      if (prepared && !prepared.ok) {
        return reply.status(400).send({ error: prepared.error });
      }

      // A resend of a message the server already has (same clientId) gets that message back instead of a second copy
      const selfPayload = await sendOnce(userId, clientId, async (): Promise<unknown> => {
        let anonName: string | undefined;
        let anonEmoji: string | undefined;
        if (channel.isAnonymous) {
          const anonProfile = await getOrCreateAnonProfile(channel.id, userId);
          anonName = anonProfile.anonName;
          anonEmoji = anonProfile.anonEmoji;
        }

        const message = await prisma.message.create({
          data: {
            channelId,
            userId,
            content: poll
              ? pollFallbackContent(poll)
              : isForward
                ? quoted!.content
                : content || "",
            quotedMessageId: quotedMessageId || undefined,
            anonName,
            anonEmoji,
            ...(poll ? { poll: { create: pollCreateData(poll) } } : {}),
          },
        });

        // Link or create attachments
        if (isForward) {
          // Same stored files, new rows: deleting the original only soft-deletes its own rows. uploaderId stays the
          // original uploader's so the forwarder gains no right to delete the underlying file.
          const originals = await prisma.attachment.findMany({
            where: { messageId: quoted!.id, isDeleted: false },
          });
          await prisma.attachment.createMany({
            data: originals.map(({ id, createdAt, updatedAt, ...a }) => ({
              ...a,
              channelId,
              messageId: message.id,
            })),
          });
        } else if (prepared?.ok && prepared.items.length > 0) {
          await applyAttachments(prepared.items, {
            messageId: message.id,
            channelId: channel.id,
            workspaceId: channel.workspaceId,
            uploaderId: userId,
          });
        }

        const fullMessage = await prisma.message.findUnique({
          where: { id: message.id },
          include: {
            user: {
              select: {
                id: true,
                username: true,
                displayName: true,
                avatarUrl: true,
                status: true,
              },
            },
            quotedMessage: quotedMessageInclude,
            bot: true,
            attachments: true,
            reactions: true,
            poll: pollInclude,
            _count: {
              select: { replies: true },
            },
          },
        });

        if (!fullMessage) throw new Error("Failed to retrieve created message");

        const payload = {
          ...fullMessage,
          replyCount: 0,
          workspaceId: channel.workspaceId,
          ...(clientId ? { clientId } : {}),
        };
        // Non-anonymous rooms get `payload` unsanitized, so its poll is turned into the shared view here
        const broadcastPayload = fullMessage.poll
          ? { ...payload, poll: toPollView(fullMessage.poll, null, channel.isAnonymous) }
          : payload;

        const selfPayload = sanitizeMessageForViewer(
          payload,
          userId,
          channel.isAnonymous,
        );
        const publicPayload = sanitizeMessageForViewer(
          payload,
          "public",
          channel.isAnonymous,
        );

        // Scoped realtime broadcast via Socket.IO
        if (fastify.io) {
          if (channel.isAnonymous) {
            // In anonymous channels, broadcast masked payload to room and self-payload to author
            fastify.io
              .to(`channel:${channel.id}`)
              .emit(SOCKET_EVENTS.MESSAGE_NEW, publicPayload);
            fastify.io
              .to(`user:${userId}`)
              .emit(SOCKET_EVENTS.MESSAGE_NEW, selfPayload);
          } else if (channel.type === "PUBLIC") {
            await emitToPublicChannel(fastify.io, channel, SOCKET_EVENTS.MESSAGE_NEW, broadcastPayload);
          } else {
            // Members of this private / direct channel only. One emit to all the rooms, so a socket that is in several
            // (its user room and the open channel's room) still gets the message once, not once per room
            fastify.io
              .to([...channel.members.map((m: { userId: string }) => `user:${m.userId}`), `channel:${channel.id}`])
              .emit(SOCKET_EVENTS.MESSAGE_NEW, broadcastPayload);
          }
        }

        // Process mentions & trigger DM notifications (skip in anonymous channels to preserve total anonymity)
        if (!channel.isAnonymous) {
          handleMessageMentions({
            workspaceId: channel.workspaceId,
            channelId: channel.id,
            authorId: userId,
            content: content || "",
            messageId: message.id,
            io: fastify.io,
          }).catch((err) =>
            fastify.log.error(err, "Failed to process message mentions"),
          );
        }

        return selfPayload;
      });

      return reply.status(201).send(selfPayload);
    },
  );

  // Update Channel topic & description
  fastify.patch(
    "/:channelId",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;

      const updateSchema = z.object({
        name: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/).optional(),
        topic: z.string().max(250).optional(),
        description: z.string().max(500).optional(),
      });

      const parseResult = updateSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply
          .status(400)
          .send({ error: parseResult.error.errors[0].message });
      }

      if (parseResult.data.name && parseResult.data.name.toLowerCase() !== access.channel.name.toLowerCase()) {
        if (parseResult.data.name === ACTIVITY_CHANNEL) {
          return reply.status(409).send({ error: `#${ACTIVITY_CHANNEL} is a reserved channel name` });
        }
        const existingChannel = await prisma.channel.findFirst({
          where: {
            workspaceId: access.channel.workspaceId,
            name: { equals: parseResult.data.name, mode: 'insensitive' },
            type: { not: 'DIRECT' },
            id: { not: channelId },
          },
        });
        if (existingChannel) {
          return reply.status(409).send({
            error: `A channel named "#${parseResult.data.name}" already exists in this workspace`,
          });
        }
      }

      // Always include the full member list in the broadcast payload: clients
      // replace their local channel object with whatever comes over the socket,
      // so a partial object here would silently wipe out per-member state
      // (read receipts, notification preference) until the next full refetch.
      const updated = await prisma.channel.update({
        where: { id: channelId },
        data: parseResult.data,
        include: {
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  displayName: true,
                  avatarUrl: true,
                  status: true,
                },
              },
            },
          },
        },
      });

      if (fastify.io) {
        await emitChannel(`channel:${channelId}`, "channel:updated", updated);
        await emitChannel(`workspace:${updated.workspaceId}`, "channel:updated", updated);
      }

      return reply.send(sanitizeChannelForViewer(updated, userId));
    },
  );

  // Delete Channel
  fastify.delete(
    "/:channelId",
    { preHandler: [fastify.authenticate] },
    async (request, reply) => {
      const { channelId } = request.params as { channelId: string };
      const userId = (request.user as { id: string }).id;

      const access = await verifyChannelAccess(userId, channelId, reply);
      if (!access) return;
      const channel = access.channel;

      if (channel.name === "general" || channel.name === ACTIVITY_CHANNEL) {
        return reply.status(400).send({
          error: `The default #${channel.name} channel cannot be deleted`,
        });
      }

      const wsMember = await prisma.workspaceMember.findUnique({
        where: {
          workspaceId_userId: { workspaceId: channel.workspaceId, userId },
        },
      });

      const canDelete =
        access.isSuperAdmin ||
        channel.createdById === userId ||
        wsMember?.role === "OWNER" ||
        wsMember?.role === "ADMIN";

      if (!canDelete) {
        return reply
          .status(403)
          .send({ error: "You do not have permission to delete this channel" });
      }

      // The channel's messages, attachments and recordings go with it (cascade). Unsent uploads would only be unlinked
      // (SetNull), so they are removed too; then the stored files nothing else uses (a forwarded copy keeps its file).
      const [files, recordings] = await Promise.all([
        prisma.attachment.findMany({ where: { channelId }, select: { fileKey: true } }),
        prisma.recording.findMany({ where: { channelId }, select: { thumbnailUrl: true } }),
      ]);
      await prisma.$transaction([
        prisma.attachment.deleteMany({ where: { channelId, messageId: null } }),
        prisma.channel.delete({ where: { id: channelId } }),
      ]);
      deleteUnusedFiles([
        ...files.map((f) => f.fileKey),
        ...recordings.map((r) => fileKeyFromUrl(r.thumbnailUrl)),
      ]).catch((err) => fastify.log.error(err, "Could not delete the files of a deleted channel"));
      audit(request, { action: 'channel.delete', actorId: userId, workspaceId: channel.workspaceId, targetType: 'channel', targetId: channelId, metadata: { name: channel.name, type: channel.type } });

      if (fastify.io) {
        fastify.io
          .to(`workspace:${channel.workspaceId}`)
          .emit("channel:deleted", { channelId });
      }

      // DMs have no meaningful name; private channel names stay out of the public activity feed.
      if (channel.type === "PUBLIC" || channel.type === "PRIVATE") {
        const actor = await prisma.user.findUnique({
          where: { id: userId },
          select: { displayName: true, username: true },
        });
        const target =
          channel.type === "PUBLIC" ? `#${channel.name}` : "a private channel";
        await postActivity(
          channel.workspaceId,
          `🗑️ **${actor?.displayName || actor?.username || "Someone"}** deleted ${target}`,
          fastify.io,
        );
      }

      return reply.send({ success: true, channelId });
    },
  );
};
