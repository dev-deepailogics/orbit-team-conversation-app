import { prisma } from '@orbit/db';
import { extractMentionTokens, matchMentionedUserIds, mentionsChannel } from './mentionParser.js';
import { findMentionedGroups, groupMemberIds } from './userGroups.js';

/**
 * Members of `channelId` who are alerted about a new message:
 *  - in a 1:1 DM, the other person unless they muted it (a DM is all addressed to them, so an @mention changes
 *    nothing, and muting it silences it completely);
 *  - anyone the message @mentions by name, always, even if they muted the channel or are outside `among`;
 *  - on `@channel`, every member set to ALL or MENTIONS (muting a channel silences @channel too);
 *  - on `@group` (a user group's handle), the members of that group who are in this channel, on the same terms as
 *    `@channel`: someone who muted the channel is not alerted;
 *  - otherwise members set to ALL, limited to `among` when given (e.g. the people in a thread). With `followers`,
 *    members of `among` set to MENTIONS are alerted too: a thread someone is part of is addressed to them, so only
 *    MUTED silences it.
 * `excludeUserId` is the author (null for bots). Push and the in-app alert (pushService.ts) both use this list.
 */
export async function getAlertRecipientIds(
  channelId: string,
  content: string,
  excludeUserId: string | null,
  among?: string[],
  followers = false,
  fromBot = false,
): Promise<string[]> {
  // Messages bots post follow each member's separate bot setting (the Bots tab), people's follow the conversation's own.
  const prefKey = fromBot ? 'botNotificationPreference' : 'notificationPreference';
  const scope = among?.filter((id) => id !== excludeUserId);
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { type: true, workspaceId: true } });
  const hasMentions = channel?.type !== 'DIRECT' && extractMentionTokens(content).length > 0;
  if (scope?.length === 0 && !hasMentions) return [];

  const inScopePreferences = followers ? (['ALL', 'MENTIONS'] as const) : (['ALL'] as const);
  const wantsAlert = (preference: string) => (inScopePreferences as readonly string[]).includes(preference);

  // A mention can reach any member, so it needs the whole channel; otherwise only the in-scope members can match.
  const notAuthor = excludeUserId ? { userId: { not: excludeUserId } } : {};
  const members = await prisma.channelMember.findMany({
    where: hasMentions
      ? { channelId, ...notAuthor }
      : {
          channelId,
          [prefKey]: { in: [...inScopePreferences] },
          ...(scope ? { userId: { in: scope } } : notAuthor),
        },
    select: {
      notificationPreference: true,
      botNotificationPreference: true,
      user: { select: { id: true, username: true, displayName: true } },
    },
  });
  if (!hasMentions) return members.map((m) => m.user.id);

  const mentioned = new Set(matchMentionedUserIds(content, members.map((m) => m.user)));
  const channelWide = mentionsChannel(content);
  const groupMembers = channel ? groupMemberIds(await findMentionedGroups(channel.workspaceId, content)) : new Set<string>();
  const inScope = scope ? new Set(scope) : null;
  const prefOf = (m: (typeof members)[number]) => m[prefKey];
  return members
    .filter(
      (m) =>
        mentioned.has(m.user.id) ||
        ((channelWide || groupMembers.has(m.user.id)) && prefOf(m) !== 'MUTED') ||
        (wantsAlert(prefOf(m)) && (!inScope || inScope.has(m.user.id))),
    )
    .map((m) => m.user.id);
}

/**
 * Who is alerted about a thread reply: the people "in" the thread who are still in the channel and haven't muted it,
 * plus any channel member the reply @mentions (see getAlertRecipientIds). Never the reply's own author.
 * In the thread means: wrote the parent, replied, or was @mentioned by name, or through a user group, in the parent or an
 * earlier reply (being pulled into a thread follows it, like Slack). A mentions-only setting is about the channel's own posts, so it does not
 * silence a thread the member is part of. Other members of the channel are not alerted. In a DM everyone in it is part
 * of every thread (there is no one else it could be for), so all its members set to ALL are alerted.
 */
export async function getThreadAlertRecipientIds(
  parentMessageId: string,
  channelId: string,
  excludeUserId: string | null,
  content: string,
): Promise<string[]> {
  const [channel, thread] = await Promise.all([
    prisma.channel.findUnique({ where: { id: channelId }, select: { type: true, workspaceId: true } }),
    prisma.message.findMany({
      where: { OR: [{ id: parentMessageId }, { parentMessageId }] },
      select: { userId: true, content: true },
    }),
  ]);
  if (channel?.type === 'DIRECT') return getAlertRecipientIds(channelId, content, excludeUserId);

  const participants = new Set(thread.map((t) => t.userId).filter((id): id is string => !!id));

  // People named earlier in the thread follow it too. Matched against the channel's members, like a live mention.
  const history = thread.map((t) => t.content).join('\n');
  if (extractMentionTokens(history).length > 0) {
    const members = await prisma.channelMember.findMany({
      where: { channelId },
      select: { user: { select: { id: true, username: true, displayName: true } } },
    });
    for (const id of matchMentionedUserIds(history, members.map((m) => m.user))) participants.add(id);
    // So do the members of a user group named earlier (those who are in this channel).
    if (channel) {
      const inChannel = new Set(members.map((m) => m.user.id));
      for (const id of groupMemberIds(await findMentionedGroups(channel.workspaceId, history))) {
        if (inChannel.has(id)) participants.add(id);
      }
    }
  }

  return getAlertRecipientIds(channelId, content, excludeUserId, [...participants], true);
}
