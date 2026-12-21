import type { Channel } from '@orbit/types';

export const isDirectChannel = (c: Pick<Channel, 'type'>) => c.type === 'DIRECT' || (c.type as string) === 'GROUP_DIRECT';

/**
 * The name to show for a channel. DM channels are stored with a generated name ("dm-ab12-cd34"), so a DM is named
 * after the other people in it (display names, not usernames); everything else keeps its own name.
 */
export function channelDisplayName(channel: Pick<Channel, 'type' | 'name' | 'members'>, myId?: string | null): string {
  if (!isDirectChannel(channel)) return channel.name;
  const others = (channel.members ?? [])
    .filter((m) => m.userId !== myId)
    .map((m) => m.user?.displayName || m.user?.username)
    .filter(Boolean);
  return others.join(', ') || (channel.members?.length ? 'Notes to self' : 'Direct message');
}
