import { prisma, Prisma } from '@orbit/db';
import { SOCKET_EVENTS } from '@orbit/types';
import { getOrCreateSystemBot } from './systemBot.js';
import { extractMentionTokens, matchMentionedUserIds, mentionsChannel } from './mentionParser.js';
import { messageIdWithPushOverride } from './pushService.js';
import { unreadMessageSql } from './unread.js';
import { findMentionedGroups } from './userGroups.js';
import { toPlainText } from './plainText.js';
import { isDirectChannel } from './channelName.js';

export async function handleMessageMentions({
  workspaceId,
  channelId,
  authorId,
  content,
  messageId,
  parentMessageId,
  io,
}: {
  workspaceId: string;
  channelId: string;
  authorId: string;
  content: string;
  messageId: string;
  /** Set when the mention is a thread reply: the thread's parent message. */
  parentMessageId?: string;
  io?: any;
}) {
  try {
    if (!content || !authorId || !workspaceId) return;
    // Bail out before the member lookup below if there's no "@" at all.
    if (extractMentionTokens(content).length === 0) return;

    // 2. Fetch channel details
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { id: true, name: true, type: true, workspaceId: true },
    });
    if (!channel) return;

    // 3. Fetch author information
    const author = await prisma.user.findUnique({
      where: { id: authorId },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const authorName = author?.displayName || author?.username || 'Teammate';

    // 4. Fetch all workspace members to match against mention tokens
    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId },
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
    });

    // 5. Match users (case-insensitive username or displayName), excluding author
    const candidates = members.map((m) => m.user).filter((u): u is NonNullable<typeof u> => !!u);
    const mentionedIds = new Set(matchMentionedUserIds(content, candidates, authorId));
    const uniqueTargets = candidates.filter((u) => mentionedIds.has(u.id));
    // Plain text for the notification body; the bot DM below quotes it inside markdown, where plain text is fine too.
    // A DM's own name is generated ("dm-ab12-cd34"), so it is never shown: say what kind of conversation it is.
    const channelLabel = isDirectChannel(channel.type) ? 'a direct message' : `#${channel.name}`;
    const cleanSnippet = toPlainText(content, 250);

    // 5b. @channel, or @<group> (a user group's handle): one in-app notification per channel member it reaches who
    // hasn't muted the channel (not the author, not anyone personally mentioned: they get the fuller notice below).
    // A group reaches only its members who are in this channel. No bot DM per member: that would flood everyone's DMs.
    const wholeChannel = mentionsChannel(content);
    const groups = await findMentionedGroups(workspaceId, content);
    if (wholeChannel || groups.length > 0) {
      const handlesByUser = new Map<string, string[]>();
      for (const g of groups) for (const id of g.userIds) handlesByUser.set(id, [...(handlesByUser.get(id) ?? []), `@${g.handle}`]);

      const channelMembers = await prisma.channelMember.findMany({
        where: { channelId, userId: { notIn: [authorId, ...mentionedIds] }, notificationPreference: { not: 'MUTED' } },
        select: { userId: true },
      });
      const notifications = channelMembers.flatMap((m) => {
        const label = wholeChannel ? '@channel' : handlesByUser.get(m.userId)?.join(' ');
        return label
          ? [{
              userId: m.userId,
              workspaceId,
              type: 'MENTION' as const,
              title: `${authorName} mentioned ${label} in ${channelLabel}`,
              body: cleanSnippet,
              channelId: channel.id,
              messageId,
            }]
          : [];
      });
      if (notifications.length > 0) {
        const notifs = await prisma.notification.createManyAndReturn({ data: notifications });
        for (const n of notifs) io?.to(`user:${n.userId}`).emit(SOCKET_EVENTS.NOTIFICATION_NEW, n);
      }
    }

    if (uniqueTargets.length === 0) return;

    // Members of the conversation are already alerted by the message itself (alertRecipients.ts: a mention by name
    // always alerts), so their Orbit Bot note is posted silently; only someone outside it is alerted by the note.
    const inConversation = new Set(
      (
        await prisma.channelMember.findMany({
          where: { channelId, userId: { in: uniqueTargets.map((u) => u.id) } },
          select: { userId: true },
        })
      ).map((m) => m.userId),
    );

    const locationText = parentMessageId
      ? `in a thread in [${channelLabel}](channel://${channel.id})`
      : `in [${channelLabel}](channel://${channel.id})`;
    // In-app link the web app opens at that exact message (and its thread): message://<channel>/<message>[/<parent>]
    const messageLink = `message://${channel.id}/${messageId}${parentMessageId ? `/${parentMessageId}` : ''}`;

    // 6. Notify each mentioned user
    for (const targetUser of uniqueTargets) {
      // 6a. Create in-app notification record
      const notif = await prisma.notification.create({
        data: {
          userId: targetUser.id,
          workspaceId,
          type: 'MENTION',
          title: `${authorName} mentioned you in ${channelLabel}`,
          body: cleanSnippet,
          channelId: channel.id,
          messageId,
        },
      });

      if (io) {
        io.to(`user:${targetUser.id}`).emit(SOCKET_EVENTS.NOTIFICATION_NEW, notif);
      }

      // 6b. If message was sent outside of a 1:1 DM with this user, send notification to user's DM
      if (channel.type !== 'DIRECT') {
        // Find or create the 1:1 Direct Message channel between author and target user
        let dmChannel = await prisma.channel.findFirst({
          where: {
            workspaceId,
            type: 'DIRECT',
            AND: [
              { members: { some: { userId: authorId } } },
              { members: { some: { userId: targetUser.id } } },
            ],
          },
          include: {
            members: {
              include: {
                user: {
                  select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
                },
              },
            },
          },
        });

        let isNewDm = false;
        if (!dmChannel) {
          dmChannel = await prisma.channel.create({
            data: {
              workspaceId,
              name: `dm-${authorId.slice(0, 4)}-${targetUser.id.slice(0, 4)}`,
              topic: 'Direct message',
              type: 'DIRECT',
              createdById: authorId,
              members: {
                create: [
                  { userId: authorId },
                  { userId: targetUser.id },
                ],
              },
            },
            include: {
              members: {
                include: {
                  user: {
                    select: { id: true, username: true, displayName: true, avatarUrl: true, status: true },
                  },
                },
              },
            },
          });
          isNewDm = true;
        }

        if (isNewDm && io) {
          io.to(`user:${authorId}`).emit(SOCKET_EVENTS.CHANNEL_NEW, dmChannel);
          io.to(`user:${targetUser.id}`).emit(SOCKET_EVENTS.CHANNEL_NEW, dmChannel);
        }

        // Post notification message via Orbit Bot into target user's DM
        const bot = await getOrCreateSystemBot(workspaceId);
        const dmContent = `🤖 **Orbit Bot** • 🔔 **${authorName}** mentioned you ${locationText}:\n> ${cleanSnippet}\n\n[Jump to message →](${messageLink})`;

        // The note is for the mentioned person only: it alerts them (never the author, who shares this DM) unless the
        // message itself already did, and a tap opens the message they were mentioned in.
        const targetId = targetUser.id;
        const noteId = messageIdWithPushOverride({
          userIds: inConversation.has(targetId) ? [] : [targetId],
          open: { channelId: channel.id, parentMessageId },
        });
        // Typed explicitly: an inferred create input with an explicit id sends the type checker out of memory.
        const noteData: Prisma.MessageUncheckedCreateInput = { id: noteId, channelId: dmChannel.id, botAppId: bot.id, content: dmContent };
        const dmMessage = await prisma.message.create({
          data: noteData,
          include: {
            user: { select: { id: true, username: true, displayName: true, avatarUrl: true, status: true } },
            bot: true,
            attachments: true,
            reactions: { include: { user: { select: { id: true, displayName: true } } } },
            _count: { select: { replies: true } },
          },
        });

        // The author never sees the note arrive, so it mustn't come back as unread for them on their next load. Only
        // when they had nothing unread in this DM already: moving lastReadAt would otherwise hide real unread messages.
        // Uses the same rule as the unread counts.
        await prisma.$executeRaw`
          UPDATE "ChannelMember" cm SET "lastReadAt" = ${dmMessage.createdAt}
          WHERE cm."channelId" = ${dmChannel.id} AND cm."userId" = ${authorId}
            AND NOT EXISTS (
              SELECT 1 FROM "Message" m
              WHERE m."channelId" = cm."channelId" AND m.id <> ${dmMessage.id} AND ${unreadMessageSql(authorId)}
            )`;

        // Only the mentioned person is told live; the author's open DM picks the note up on its next load.
        io?.to(`user:${targetId}`).emit(SOCKET_EVENTS.MESSAGE_NEW, {
          ...dmMessage,
          replyCount: dmMessage._count.replies,
          workspaceId,
        });
      }
    }
  } catch (err) {
    console.error('Failed to handle message mentions:', err);
  }
}
