import { prisma } from '@orbit/db';
import { extractMentionTokens, matchMentionedUserIds, mentionsChannel } from './mentionParser.js';

/**
 * Members of `channelId` who are alerted about a new message:
 *  - in a 1:1 DM, the other person unless they muted it (a DM is all addressed to them, so an @mention changes
 *    nothing, and muting it silences it completely);
 *  - anyone the message @mentions by name, always, even if they muted the channel or are outside `among`;
 *  - on `@channel`, every member set to ALL or MENTIONS (muting a channel silences @channel too);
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
): Promise<string[]> {
  const scope = among?.filter((id) => id !== excludeUserId);
  const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { type: true } });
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
          notificationPreference: { in: [...inScopePreferences] },
          ...(scope ? { userId: { in: scope } } : notAuthor),
        },
    select: {
      notificationPreference: true,
      user: { select: { id: true, username: true, displayName: true } },
    },
  });
  if (!hasMentions) return members.map((m) => m.user.id);

  const mentioned = new Set(matchMentionedUserIds(content, members.map((m) => m.user)));
  const channelWide = mentionsChannel(content);
  const inScope = scope ? new Set(scope) : null;
  return members
    .filter(
      (m) =>
        mentioned.has(m.user.id) ||
        (channelWide && m.notificationPreference !== 'MUTED') ||
        (wantsAlert(m.notificationPreference) && (!inScope || inScope.has(m.user.id))),
    )
    .map((m) => m.user.id);
}

/**
 * Who is alerted about a thread reply: the people "in" the thread who are still in the channel and haven't muted it,
 * plus any channel member the reply @mentions (see getAlertRecipientIds). Never the reply's own author.
 * In the thread means: wrote the parent, replied, or was @mentioned by name in the parent or an earlier reply (being
 * pulled into a thread follows it, like Slack). A mentions-only setting is about the channel's own posts, so it does not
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
    prisma.channel.findUnique({ where: { id: channelId }, select: { type: true } }),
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
  }

  return getAlertRecipientIds(channelId, content, excludeUserId, [...participants], true);
}
