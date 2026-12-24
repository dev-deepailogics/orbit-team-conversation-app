import type { Channel, WorkspaceMember } from '@orbit/types';

export const isDirect = (c: Channel) => c.type === 'DIRECT' || c.type === 'GROUP_DIRECT';

// DMs are named "dm-xxxx" server-side; show the other people instead, like Slack.
export function channelLabel(channel: Channel, myId: string | undefined): string {
  if (!isDirect(channel)) return channel.name;
  const members = channel.members ?? [];
  const others = members.filter(m => m.userId !== myId).map(m => m.user?.displayName || m.user?.username || 'Unknown');
  if (others.length) return others.join(', ');
  const me = members.find(m => m.userId === myId)?.user;
  return `${me?.displayName ?? 'You'} (you)`;
}

// The other person in a 1:1 DM (yourself in a self-DM); undefined for channels and group DMs.
function dmPeer(channel: Channel, myId: string | undefined) {
  if (channel.type !== 'DIRECT') return undefined;
  const members = channel.members ?? [];
  return members.find(m => m.userId !== myId) ?? members[0];
}

// 1:1 DMs (and self-DMs) show the other person's photo; group DMs keep initials.
export const dmAvatarUrl = (channel: Channel, myId: string | undefined) => dmPeer(channel, myId)?.user?.avatarUrl ?? null;
export const dmPeerId = (channel: Channel, myId: string | undefined) => dmPeer(channel, myId)?.userId;

export function channelPrefix(channel: Channel): string {
  if (channel.isAnonymous) return '🎭';
  return channel.type === 'PRIVATE' ? '🔒' : '#';
}

// Like web/Slack, every workspace member gets a DM row. Members without a 1:1 channel yet get a
// placeholder (fake id, never sent to the server); the real channel is created on first tap.
const PENDING_DM = 'pending-dm:';
export const pendingDMUserId = (c: Channel) => (c.id.startsWith(PENDING_DM) ? c.members?.[0]?.userId : undefined);

function pendingDMs(dms: Channel[], members: WorkspaceMember[], myId: string | undefined): Channel[] {
  const peers = new Set(
    dms
      .filter(c => c.type === 'DIRECT' && c.members?.length)
      .map(c => c.members!.find(m => m.userId !== myId)?.userId ?? myId), // self-DM → me
  );
  return members
    .filter(m => !peers.has(m.userId))
    .map(m => ({ id: PENDING_DM + m.userId, workspaceId: m.workspaceId, name: '', type: 'DIRECT', members: [m] }) as Channel);
}

// Same as web's sidebar setting (member settings key "sidebarSort"), so the choice follows the user across devices.
export type SidebarSort = 'recent' | 'alphabetical';
export const isSidebarSort = (v: unknown): v is SidebarSort => v === 'recent' || v === 'alphabetical';
export const SIDEBAR_SORT_OPTIONS: { value: SidebarSort; label: string; hint: string }[] = [
  { value: 'recent', label: 'Recent activity', hint: 'Conversations with the newest messages first' },
  { value: 'alphabetical', label: 'Alphabetical', hint: 'Channels, groups and people from A to Z' },
];

export interface ChannelOrder {
  sort: SidebarSort;
  unread: Record<string, number>;
  // channelId → last top-level message time (epoch ms)
  activity: Record<string, number>;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

// Unread first (newest first) in either mode, then the chosen order; a read conversation drops back to its place.
function orderChannels(list: Channel[], myId: string | undefined, { sort, unread, activity }: ChannelOrder): Channel[] {
  return list
    .map(c => ({
      c,
      name: channelLabel(c, myId),
      at: activity[c.id] ?? (Date.parse(c.createdAt ?? '') || 0),
      unread: (unread[c.id] ?? 0) > 0,
    }))
    .sort((a, b) => {
      if (a.unread !== b.unread) return a.unread ? -1 : 1;
      if ((a.unread || sort === 'recent') && a.at !== b.at) return b.at - a.at;
      return collator.compare(a.name, b.name);
    })
    .map(d => d.c);
}

export function splitChannels(
  channels: Channel[],
  myId: string | undefined,
  members: WorkspaceMember[] = [],
  order: ChannelOrder = { sort: 'alphabetical', unread: {}, activity: {} },
) {
  const dms = channels.filter(isDirect);
  return {
    channels: orderChannels(channels.filter(c => !isDirect(c) && !c.isArchived), myId, order),
    dms: orderChannels([...dms, ...pendingDMs(dms, members, myId)], myId, order),
  };
}

// This person's notification setting for a conversation: its messages' or its bots' (ALL until they choose).
export function notificationPreferenceOf(
  channel: Channel,
  myId: string | undefined,
  scope: 'messages' | 'bots',
): 'ALL' | 'MENTIONS' | 'MUTED' {
  const mine = channel.members?.find(m => m.userId === myId);
  return (scope === 'bots' ? mine?.botNotificationPreference : mine?.notificationPreference) ?? 'ALL';
}
