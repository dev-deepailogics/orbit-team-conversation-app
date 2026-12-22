import { getThreadAlertRecipientIds } from '../services/alertRecipients.js';
import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { prisma, Prisma } from '@orbit/db';
import { POLL_LIMITS, SOCKET_EVENTS } from '@orbit/types';
import { z } from 'zod';
import { audit } from '../services/audit.js';
import { applyAttachments, attachmentInputSchema, prepareAttachments } from '../services/attachments.js';
import { quotedMessageInclude, verifyMessageAccess, verifyQuotable, verifyWorkspaceMember, visibleChannelsWhere } from '../utils/security.js';
import { handleMessageMentions } from '../services/mentionService.js';
import { emitPerViewer, getOrCreateAnonProfile, sanitizeMessageForViewer } from '../services/anonymousService.js';
import { ACTIVITY_CHANNEL, postActivity } from '../services/systemBot.js';
import { castPollVote, pollInclude, PollVoteError, toPollView } from '../services/pollService.js';
import { deleteUnusedFiles, fileKeyFromUrl } from '../services/storedFiles.js';
import { sendOnce } from '../services/sendOnce.js';
import { notifyBody } from '../services/notifyBody.js';

export const MIN_SEARCH_LENGTH = 3;

const searchQuerySchema = z.object({
  workspaceId: z.string().min(1, 'workspaceId is required'),
  q: z.string().optional().default(''),
  channelId: z.string().optional(),
  userId: z.string().optional(),
  hasAttachment: z.enum(['true', 'false']).optional(),
  // Only messages with an attachment of this kind (implies hasAttachment).
  fileType: z.enum(['images', 'pdfs', 'documents', 'spreadsheets', 'presentations', 'audio', 'video']).optional(),
  after: z.coerce.date().optional(),
  before: z.coerce.date().optional(),
  sort: z.enum(['newest', 'oldest']).optional().default('newest'),
  // Only channels the caller is a member of (leaves out public channels they never joined).
  onlyMine: z.enum(['true', 'false']).optional(),
  limit: z.string().optional().default('20'),
  page: z.string().optional().default('1'),
});

// Attachment MIME types per searchable file kind.
const FILE_TYPE_WHERE: Record<string, Prisma.AttachmentWhereInput[]> = {
  images: [{ fileType: { startsWith: 'image/' } }],
  pdfs: [{ fileType: 'application/pdf' }],
  documents: [
    { fileType: { contains: 'word' } },
    { fileType: { contains: 'opendocument.text' } },
    { fileType: { contains: 'rtf' } },
    { fileType: 'text/plain' },
    { fileType: 'text/markdown' },
  ],
  spreadsheets: [{ fileType: { contains: 'sheet' } }, { fileType: { contains: 'excel' } }, { fileType: 'text/csv' }],
  presentations: [{ fileType: { contains: 'presentation' } }, { fileType: { contains: 'powerpoint' } }],
  audio: [{ fileType: { startsWith: 'audio/' } }],
  video: [{ fileType: { startsWith: 'video/' } }],
};

const threadReplySchema = z.object({
  content: z.string().optional().default(''),
  quotedMessageId: z.string().optional(),
  attachments: z.array(attachmentInputSchema).optional(),
  // Echoed back so the sender can swap its "sending" placeholder for the reply (see the channel message route)
  clientId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
}).refine((data) => (data.content && data.content.trim().length > 0) || (data.attachments && data.attachments.length > 0), {
  message: 'Reply must contain text or at least one attachment',
});

const reactionSchema = z.object({
  emoji: z.string().min(1),
});

// Text, plus optionally files to add and ids of the message's own files to remove. The text may be empty only if
// the message still has a file afterwards (checked in the route, which knows what the message holds).
const editMessageSchema = z.object({
  content: z.string(),
  attachments: z.array(attachmentInputSchema).max(10).optional(),
  removeAttachmentIds: z.array(z.string()).max(50).optional(),
});

// The full set of options the voter now picks; [] takes their vote back
const pollVoteSchema = z.object({
  optionIds: z.array(z.string().min(1)).max(POLL_LIMITS.maxOptions),
});

export const messageRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // Search messages within a workspace (multi-tenant & channel-access protected)
  fastify.get('/search', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const currentUserId = (request.user as { id: string }).id;
    const parseResult = searchQuerySchema.safeParse(request.query);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.errors[0].message });
    }

    const { workspaceId, q, channelId, userId: filterUserId, hasAttachment, fileType, after, before, sort, onlyMine, limit, page } =
      parseResult.data;
    const queryTerm = q.trim();

    // Verify workspace membership (or SUPER_ADMIN)
    const membership = await verifyWorkspaceMember(currentUserId, workspaceId, reply);
    if (!membership) return;
    const isSuperAdmin = membership.isSuperAdmin;

    // Resolve accessible channels for current user in this workspace
    const accessibleChannels = await prisma.channel.findMany({
      where: {
        workspaceId,
        isArchived: false,
        ...(isSuperAdmin ? {} : visibleChannelsWhere(currentUserId)),
        ...(channelId ? { id: channelId } : {}),
        ...(onlyMine === 'true' ? { members: { some: { userId: currentUserId } } } : {}),
      },
      select: { id: true },
    });

    const accessibleChannelIds = accessibleChannels.map((c) => c.id);
    if (accessibleChannelIds.length === 0) {
      return reply.send({
        messages: [],
        total: 0,
        page: 1,
        limit: parseInt(limit, 10) || 20,
      });
    }

    // Text searches need at least MIN_SEARCH_LENGTH characters ("a" matches nearly every message); a shorter one
    // returns nothing. Filter-only searches (by author / attachments) are unaffected.
    if (queryTerm.length > 0 && queryTerm.length < MIN_SEARCH_LENGTH) {
      return reply.send({ messages: [], total: 0, page: 1, limit: parseInt(limit, 10) || 20, hasMore: false });
    }

    // If query is empty and no specific filters are applied, return empty
    if (!queryTerm && !filterUserId && hasAttachment !== 'true' && !fileType) {
      return reply.send({
        messages: [],
        total: 0,
        page: 1,
        limit: parseInt(limit, 10) || 20,
      });
    }

    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const offsetNum = (pageNum - 1) * limitNum;

    const whereClause: any = {
      channelId: { in: accessibleChannelIds },
      isDeleted: false,
    };

    // Filtering by author would unmask anonymous posts, so those channels are left out of author-filtered searches.
    if (filterUserId) {
      whereClause.channel = { isAnonymous: false };
    }

    if (queryTerm) {
      const contentMatch = { content: { contains: queryTerm, mode: 'insensitive' } };
      // A file search also finds files by name, not only by the text of the message they were posted with.
      whereClause.OR =
        hasAttachment === 'true' || fileType
          ? [contentMatch, { attachments: { some: { isDeleted: false, fileName: { contains: queryTerm, mode: 'insensitive' } } } }]
          : [contentMatch];
    }

    if (filterUserId) {
      whereClause.userId = filterUserId;
    }

    if (fileType) {
      whereClause.attachments = { some: { isDeleted: false, OR: FILE_TYPE_WHERE[fileType] } };
    } else if (hasAttachment === 'true') {
      whereClause.attachments = {
        some: { isDeleted: false },
      };
    }

    if (after || before) {
      whereClause.createdAt = { ...(after ? { gte: after } : {}), ...(before ? { lt: before } : {}) };
    }

    // Fetch one extra row to know whether another page exists, and only count the total on the first page
    // (counting every page on every keystroke is what made broad searches expensive).
    const [fetched, total] = await Promise.all([
      prisma.message.findMany({
        where: whereClause,
        orderBy: sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limitNum + 1,
        skip: offsetNum,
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
            select: {
              id: true,
              name: true,
              avatarUrl: true,
            },
          },
          channel: {
            select: {
              id: true,
              name: true,
              type: true,
              topic: true,
              isAnonymous: true,
            },
          },
          attachments: {
            where: { isDeleted: false },
            select: {
              id: true,
              fileName: true,
              fileUrl: true,
              fileType: true,
              fileSize: true,
            },
          },
          reactions: {
            include: {
              user: {
                select: { id: true, username: true, displayName: true },
              },
            },
          },
          _count: {
            select: { replies: true },
          },
        },
      }),
      pageNum === 1 ? prisma.message.count({ where: whereClause }) : Promise.resolve(null),
    ]);
    const hasMore = fetched.length > limitNum;
    const messages = fetched.slice(0, limitNum);

    return reply.send({
      // Anonymous channels: hide the real author (and anything else that identifies them) per viewer.
      messages: messages.map((m) => sanitizeMessageForViewer(m, currentUserId, !!m.channel?.isAnonymous)),
      total,
      page: pageNum,
      limit: limitNum,
      hasMore,
    });
  });

  // Get thread replies for a parent message. Paged like the channel's messages: with `limit` (and `cursor` for older
  // pages) it returns the newest `limit` replies, oldest to newest, plus hasMore/nextCursor for the page before them.
  // Without either, it returns every reply (what older app builds expect).
  fastify.get('/:messageId/replies', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;
    const { cursor, limit } = request.query as { cursor?: string; limit?: string };
    const paged = cursor !== undefined || limit !== undefined;
    const take = Math.min(Math.max(parseInt(limit ?? '', 10) || 30, 5), 100);

    // Verify tenant and channel access
    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;

    if (cursor) {
      const inThread = await prisma.message.findFirst({ where: { id: cursor, parentMessageId: messageId }, select: { id: true } });
      if (!inThread) return reply.status(400).send({ error: 'Invalid cursor' });
    }

    const parentMessage = await prisma.message.findUnique({
      where: { id: messageId },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
        },
        quotedMessage: quotedMessageInclude,
        attachments: true,
        reactions: {
          include: {
            user: { select: { id: true, username: true, displayName: true } },
          },
        },
        poll: pollInclude,
        // The total, now that a client only holds the replies it has loaded
        _count: { select: { replies: true } },
      },
    });

    const rawReplies = await prisma.message.findMany({
      where: { parentMessageId: messageId },
      // Paged: newest first (id breaks ties so the cursor is stable); flipped to chronological below
      orderBy: paged ? [{ createdAt: 'desc' }, { id: 'desc' }] : { createdAt: 'asc' },
      ...(paged ? { take: take + 1, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}) } : {}),
      include: {
        user: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
        },
        quotedMessage: quotedMessageInclude,
        attachments: true,
        reactions: {
          include: {
            user: { select: { id: true, username: true, displayName: true } },
          },
        },
      },
    });

    const hasMore = paged && rawReplies.length > take;
    const chunk = hasMore ? rawReplies.slice(0, take) : rawReplies;
    const nextCursor = hasMore && chunk.length > 0 ? chunk[chunk.length - 1].id : null;
    const replies = paged ? [...chunk].reverse() : chunk;

    const isAnon = access.channel.isAnonymous;
    const sanitizedParent = sanitizeMessageForViewer(
      parentMessage && { ...parentMessage, replyCount: parentMessage._count.replies },
      userId,
      isAnon,
    );
    const sanitizedReplies = replies.map((r) => sanitizeMessageForViewer(r, userId, isAnon));

    return reply.send({
      parent: sanitizedParent,
      replies: sanitizedReplies,
      hasMore,
      nextCursor,
    });
  });

  // Reply in thread
  fastify.post('/:messageId/replies', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;

    // Verify tenant and channel access
    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;
    const parent = access.message;

    const parseResult = threadReplySchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.errors[0].message });
    }

    const { content, attachments, quotedMessageId, clientId } = parseResult.data;
    if (quotedMessageId && !(await verifyQuotable(userId, quotedMessageId, parent.channelId, reply))) return;

    // Files the client names must be its own uploads. Checked now, before anything is created.
    const preparedAttachments = await prepareAttachments(userId, access.channel.workspaceId, attachments);
    if (!preparedAttachments.ok) return reply.status(400).send({ error: preparedAttachments.error });

    // A resend of a reply the server already has (same clientId) gets that reply back instead of a second copy
    const selfReply = await sendOnce(userId, clientId, async (): Promise<unknown> => {
      let anonName: string | undefined;
      let anonEmoji: string | undefined;
      if (access.channel.isAnonymous) {
        const anonProfile = await getOrCreateAnonProfile(parent.channelId, userId);
        anonName = anonProfile.anonName;
        anonEmoji = anonProfile.anonEmoji;
      }

      const replyMessage = await prisma.message.create({
        data: {
          channelId: parent.channelId,
          parentMessageId: parent.id,
          userId,
          content: content || '',
          quotedMessageId: quotedMessageId || undefined,
          anonName,
          anonEmoji,
        },
      });

      // Link or create attachments (already verified to be the caller's own uploads)
      if (preparedAttachments.ok && preparedAttachments.items.length > 0) {
        await applyAttachments(preparedAttachments.items, {
          messageId: replyMessage.id,
          channelId: parent.channelId,
          workspaceId: access.channel.workspaceId,
          uploaderId: userId,
        });
      }

      const storedReply = await prisma.message.findUnique({
        where: { id: replyMessage.id },
        include: {
          user: {
            select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
          },
          quotedMessage: quotedMessageInclude,
          attachments: true,
          reactions: true,
        },
      });

      if (!storedReply) throw new Error('Failed to retrieve reply message');
      const fullReplyMessage: typeof storedReply & { clientId?: string } = clientId ? { ...storedReply, clientId } : storedReply;

      const selfReply = sanitizeMessageForViewer(fullReplyMessage, userId, access.channel.isAnonymous);
      const publicReply = sanitizeMessageForViewer(fullReplyMessage, 'public', access.channel.isAnonymous);

      // Realtime notification to channel & thread
      if (fastify.io) {
        if (access.channel.isAnonymous) {
          fastify.io.to(`channel:${parent.channelId}`).emit(SOCKET_EVENTS.MESSAGE_NEW, {
            ...publicReply,
            isThreadReply: true,
          });
          fastify.io.to(`user:${userId}`).emit(SOCKET_EVENTS.MESSAGE_NEW, {
            ...selfReply,
            isThreadReply: true,
          });
        } else {
          fastify.io.to(`channel:${parent.channelId}`).emit(SOCKET_EVENTS.MESSAGE_NEW, {
            ...fullReplyMessage,
            isThreadReply: true,
          });
        }
      }

      // Alert the people in the thread (the parent's author and earlier repliers) set to notify on everything, plus anyone
      // the reply @mentions (always, even if muted), not the whole channel. Everyone in the channel still gets the
      // message:new above, so reply counts and an open thread stay current silently.
      if (fastify.io) {
        const threadPeople = await getThreadAlertRecipientIds(parent.id, parent.channelId, userId, content || '');
        const alert = access.channel.isAnonymous ? publicReply : fullReplyMessage;
        const body = notifyBody(alert.content, alert.attachments ?? []);
        for (const id of threadPeople) {
          fastify.io.to(`user:${id}`).emit(SOCKET_EVENTS.THREAD_REPLY_NOTIFY, { ...alert, notifyBody: body, isThreadReply: true });
        }
      }

      // Process mentions in thread reply & trigger DM notifications (skip if anonymous channel)
      if (!access.channel.isAnonymous) {
        handleMessageMentions({
          workspaceId: access.channel.workspaceId,
          channelId: parent.channelId,
          authorId: userId,
          content: content || '',
          messageId: replyMessage.id,
          parentMessageId: parent.id,
          io: fastify.io,
        }).catch((err) => fastify.log.error(err, 'Failed to process thread reply mentions'));
      }

      return selfReply;
    });

    return reply.status(201).send(selfReply);
  });

  // Vote on a poll (replaces the voter's previous answer)
  fastify.post('/:messageId/poll/votes', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;

    const parseResult = pollVoteSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.errors[0].message });
    }

    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;
    if (access.message.isDeleted) {
      return reply.status(400).send({ error: 'This poll was deleted' });
    }

    let poll;
    try {
      poll = await castPollVote(messageId, userId, parseResult.data.optionIds);
    } catch (err) {
      if (err instanceof PollVoteError) return reply.status(400).send({ error: err.message });
      throw err;
    }

    // Everyone viewing the channel gets the new totals; nothing in it says who voted, and in anonymous channels no
    // voter is listed at all. Each client keeps its own choice, which only the voter's response carries.
    const isAnon = access.channel.isAnonymous;
    fastify.io?.to(`channel:${access.message.channelId}`).emit(SOCKET_EVENTS.POLL_UPDATED, {
      messageId,
      channelId: access.message.channelId,
      poll: toPollView(poll, null, isAnon),
    });
    // The voter's other tabs and devices also need their new choice (the user room is only this user's sockets)
    const mine = toPollView(poll, userId, isAnon);
    fastify.io?.to(`user:${userId}`).emit(SOCKET_EVENTS.POLL_UPDATED, {
      messageId,
      channelId: access.message.channelId,
      poll: mine,
    });

    return reply.send(mine);
  });

  // Toggle emoji reaction
  fastify.post('/:messageId/reactions', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;

    // Verify tenant and channel access
    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;

    const parseResult = reactionSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: 'Emoji is required' });
    }

    const { emoji } = parseResult.data;

    const existing = await prisma.reaction.findUnique({
      where: {
        messageId_userId_emoji: {
          messageId,
          userId,
          emoji,
        },
      },
    });

    let action: 'added' | 'removed' = 'added';

    if (existing) {
      await prisma.reaction.delete({
        where: { id: existing.id },
      });
      action = 'removed';
    } else {
      await prisma.reaction.create({
        data: {
          messageId,
          userId,
          emoji,
        },
      });
      action = 'added';
    }

    const message = await prisma.message.findUnique({
      where: { id: messageId },
      include: {
        reactions: {
          include: {
            user: { select: { id: true, username: true, displayName: true } },
          },
        },
      },
    });

    const maskReactions = (viewerId: string) =>
      sanitizeMessageForViewer({ ...message, userId: message?.userId }, viewerId, true).reactions;

    if (fastify.io && message) {
      if (access.channel.isAnonymous) {
        // Each viewer gets reactions masked, except their own (so their reaction still shows as theirs).
        await emitPerViewer(fastify.io as any, `channel:${message.channelId}`, SOCKET_EVENTS.MESSAGE_REACTION, (viewerId) => ({
          messageId,
          userId: viewerId === userId ? userId : 'anonymous',
          emoji,
          action,
          reactions: maskReactions(viewerId),
        }));
      } else {
        fastify.io.to(`channel:${message.channelId}`).emit(SOCKET_EVENTS.MESSAGE_REACTION, {
          messageId,
          userId,
          emoji,
          action,
          reactions: message.reactions,
        });
      }
    }

    // Only public, non-anonymous channels: DMs, private and anonymous activity must not leak into #activity.
    const { channel } = access;
    if (action === 'added' && channel.type === 'PUBLIC' && !channel.isAnonymous && channel.name !== ACTIVITY_CHANNEL) {
      const actor = await prisma.user.findUnique({ where: { id: userId }, select: { displayName: true, username: true } });
      // Not awaited: the reaction response shouldn't wait on the activity post (postActivity never throws).
      void postActivity(
        channel.workspaceId,
        `${emoji} **${actor?.displayName || actor?.username || 'Someone'}** reacted to a message in #${channel.name}`,
        fastify.io,
      );
    }

    return reply.send({
      success: true,
      action,
      reactions: message ? (access.channel.isAnonymous ? maskReactions(userId) : message.reactions) : [],
    });
  });

  // Edit message (Author only)
  fastify.patch('/:messageId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;

    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;

    if (access.message.isDeleted) {
      return reply.status(400).send({ error: 'Cannot edit a deleted message' });
    }

    // Only the author edits a message. Admins (including super admins) can delete one, never rewrite what someone said.
    if (access.message.userId !== userId) {
      return reply.status(403).send({ error: 'You can only edit your own messages' });
    }

    if (access.message.quotedMessageId) {
      const quoted = await prisma.message.findUnique({ where: { id: access.message.quotedMessageId }, select: { channelId: true } });
      if (quoted && quoted.channelId !== access.message.channelId) {
        return reply.status(400).send({ error: 'Forwarded messages cannot be edited' });
      }
    }

    // A poll's content is generated from its question and options; changing it would leave the two out of step
    if (await prisma.poll.findUnique({ where: { messageId }, select: { id: true } })) {
      return reply.status(400).send({ error: 'Polls cannot be edited' });
    }

    const parseResult = editMessageSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({ error: parseResult.error.errors[0].message });
    }

    const { content, attachments: added, removeAttachmentIds } = parseResult.data;

    // Files being removed must be this message's own; files being added must be the caller's own uploads (same
    // checks as sending). Both are settled before anything changes, so a rejected edit changes nothing.
    const kept = await prisma.attachment.findMany({
      where: { messageId, isDeleted: false },
      select: { id: true, fileKey: true },
    });
    const removed = kept.filter((a) => removeAttachmentIds?.includes(a.id));
    const prepared = await prepareAttachments(userId, access.channel.workspaceId, added);
    if (!prepared.ok) return reply.status(400).send({ error: prepared.error });
    if (!content.trim() && kept.length - removed.length + prepared.items.length === 0) {
      return reply.status(400).send({ error: 'Message content cannot be empty' });
    }

    if (removed.length > 0) {
      await prisma.attachment.updateMany({ where: { id: { in: removed.map((a) => a.id) }, messageId }, data: { isDeleted: true } });
      await deleteUnusedFiles(removed.map((a) => a.fileKey));
      for (const a of removed) {
        const payload = { fileId: a.id, messageId, channelId: access.message.channelId, workspaceId: access.channel.workspaceId };
        fastify.io?.to(`channel:${access.message.channelId}`).emit(SOCKET_EVENTS.FILE_DELETE, payload);
      }
    }
    await applyAttachments(prepared.items, {
      messageId,
      channelId: access.message.channelId,
      workspaceId: access.channel.workspaceId,
      uploaderId: userId,
    });

    const updated = await prisma.message.update({
      where: { id: messageId },
      data: {
        content: content.trim(),
        isEdited: true,
      },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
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

    const isAnon = access.channel.isAnonymous;
    const sanitizedUpdated = sanitizeMessageForViewer(updated, userId, isAnon);
    const publicUpdated = sanitizeMessageForViewer(updated, 'public', isAnon);

    if (fastify.io) {
      if (isAnon) {
        fastify.io.to(`channel:${updated.channelId}`).emit('message:updated', publicUpdated);
        fastify.io.to(`user:${userId}`).emit('message:updated', sanitizedUpdated);
      } else {
        fastify.io.to(`channel:${updated.channelId}`).emit('message:updated', updated);
      }
    }

    return reply.send(sanitizedUpdated);
  });

  // Delete message (Author, Workspace Admin/Owner, or Super Admin)
  fastify.delete('/:messageId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;

    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;

    if (access.message.isDeleted) {
      return reply.status(400).send({ error: 'Message is already deleted' });
    }

    const wsMember = await prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: {
          workspaceId: access.channel.workspaceId,
          userId,
        },
      },
    });

    const isAuthor = access.message.userId === userId;
    const isWsAdmin = wsMember?.role === 'OWNER' || wsMember?.role === 'ADMIN';

    if (!isAuthor && !isWsAdmin && !access.isSuperAdmin) {
      return reply.status(403).send({ error: 'You do not have permission to delete this message' });
    }

    // When an admin deletes someone else's message, record who, so the placeholder can say "deleted by <name>"
    let deletedBy: { deletedById: string; deletedByName: string } | null = null;
    if (!isAuthor) {
      const admin = await prisma.user.findUnique({ where: { id: userId }, select: { displayName: true, username: true } });
      deletedBy = { deletedById: userId, deletedByName: admin?.displayName || admin?.username || 'an admin' };
    }

    audit(request, { action: 'message.delete', actorId: userId, workspaceId: access.channel.workspaceId, targetType: 'message', targetId: messageId, metadata: { channelId: access.channel.id, byAuthor: isAuthor } });

    // Soft delete: set isDeleted to true, clear content, and unpin
    const updated = await prisma.message.update({
      where: { id: messageId },
      data: {
        isDeleted: true,
        content: '',
        isPinned: false,
        ...(deletedBy ?? {}),
      },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
        },
        quotedMessage: quotedMessageInclude,
        attachments: true,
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

    // Its attachments (and any recording posted with it) go too, then the stored files nothing else uses.
    const attachmentIds = updated.attachments.map((a) => a.id);
    const recordings = await prisma.recording.findMany({
      where: { attachmentId: { in: attachmentIds }, isDeleted: false },
      select: { thumbnailUrl: true },
    });
    await prisma.$transaction([
      prisma.attachment.updateMany({ where: { messageId }, data: { isDeleted: true } }),
      prisma.recording.updateMany({ where: { attachmentId: { in: attachmentIds } }, data: { isDeleted: true } }),
    ]);
    deleteUnusedFiles([
      ...updated.attachments.map((a) => a.fileKey),
      ...recordings.map((r) => fileKeyFromUrl(r.thumbnailUrl)),
    ]).catch((err) => fastify.log.error(err, 'Could not delete the files of a deleted message'));

    const isAnon = access.channel.isAnonymous;
    const sanitizedUpdated = sanitizeMessageForViewer(updated, userId, isAnon);
    const publicUpdated = sanitizeMessageForViewer(updated, 'public', isAnon);

    if (fastify.io) {
      const payload = isAnon ? publicUpdated : updated;
      fastify.io.to(`channel:${access.message.channelId}`).emit('message:deleted', {
        messageId,
        channelId: access.message.channelId,
        message: payload,
      });
      fastify.io.to(`channel:${access.message.channelId}`).emit('message:updated', payload);
    }

    return reply.send({ success: true, messageId, message: sanitizedUpdated });
  });

  // Pin or unpin a message
  fastify.post('/:messageId/pin', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { messageId } = request.params as { messageId: string };
    const userId = (request.user as { id: string }).id;

    const access = await verifyMessageAccess(userId, messageId, reply);
    if (!access) return;

    const body = request.body as { isPinned?: boolean } | undefined;
    const newPinnedState =
      typeof body?.isPinned === 'boolean' ? body.isPinned : !access.message.isPinned;

    const updated = await prisma.message.update({
      where: { id: messageId },
      data: {
        isPinned: newPinnedState,
      },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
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

    const isAnonPin = access.channel.isAnonymous;
    if (fastify.io) {
      if (isAnonPin) {
        // Per viewer, so the author still sees their own message as theirs; the pinner isn't revealed.
        const room = `channel:${updated.channelId}`;
        await emitPerViewer(fastify.io as any, room, 'message:updated', (v) => sanitizeMessageForViewer(updated, v, true));
        await emitPerViewer(fastify.io as any, room, 'message:pinned', (v) => ({
          messageId: updated.id,
          channelId: updated.channelId,
          isPinned: updated.isPinned,
          message: sanitizeMessageForViewer(updated, v, true),
        }));
      } else {
        fastify.io.to(`channel:${updated.channelId}`).emit('message:updated', updated);
        fastify.io.to(`channel:${updated.channelId}`).emit('message:pinned', {
          messageId: updated.id,
          channelId: updated.channelId,
          isPinned: updated.isPinned,
          pinnedBy: userId,
          message: updated,
        });
      }
    }

    return reply.send({ success: true, message: sanitizeMessageForViewer(updated, userId, isAnonPin) });
  });
};
