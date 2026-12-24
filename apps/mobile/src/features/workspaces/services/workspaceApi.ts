import type { Channel, Workspace, WorkspaceMember, WorkspaceRole, WorkspaceSettings } from '@orbit/types';
import { api } from '@/lib/api';
import type { WorkspaceDetail } from '../types';

export async function getWorkspaces(): Promise<Workspace[]> {
  const res = await api.get<Workspace[]>('/api/workspaces');
  return res.data;
}

export async function getWorkspace(workspaceId: string): Promise<WorkspaceDetail> {
  const res = await api.get<WorkspaceDetail>(`/api/workspaces/${workspaceId}`);
  return res.data;
}

// channelId → unread count, persisted server-side via each member's lastReadAt.
export async function getUnread(workspaceId: string): Promise<Record<string, number>> {
  const res = await api.get<Record<string, number>>(`/api/channels/workspaces/${workspaceId}/unread`);
  return res.data;
}

// channelId → when it last had a top-level message (epoch ms), for "recent" sorting.
export async function getActivity(workspaceId: string): Promise<Record<string, number>> {
  const res = await api.get<Record<string, number>>(`/api/channels/workspaces/${workspaceId}/activity`);
  return res.data;
}

// The caller's own per-workspace settings; the server merges the patch. Chained so quick changes land in order.
let settingsQueue: Promise<unknown> = Promise.resolve();
export function saveMemberSettings(workspaceId: string, patch: Record<string, unknown>): Promise<unknown> {
  settingsQueue = settingsQueue.then(() => api.patch(`/api/workspaces/${workspaceId}/member-settings`, patch)).catch(() => {});
  return settingsQueue;
}

export type NotificationPreference = 'ALL' | 'MENTIONS' | 'MUTED';
// 'messages' is the conversation's own setting; 'bots' the separate one for what bots post in it.
export type NotificationScope = 'messages' | 'bots';

export async function setNotificationPreference(
  channelId: string,
  preference: NotificationPreference,
  scope: NotificationScope,
): Promise<void> {
  await api.post(`/api/channels/${channelId}/notifications`, { preference, scope });
}

export async function markChannelRead(channelId: string): Promise<void> {
  await api.post(`/api/channels/${channelId}/read`);
}

// Returns the existing DM if there is one (server dedupes), including a self-DM.
export async function openDirectMessage(workspaceId: string, targetUserId: string): Promise<Channel> {
  const res = await api.post<Channel>(`/api/channels/workspaces/${workspaceId}/dm`, { targetUserId });
  return res.data;
}

// Server allows SUPER_ADMIN or workspace OWNER/ADMIN; the mobile UI only exposes it to super admins.
export async function addWorkspaceMember(
  workspaceId: string,
  emailOrUsername: string,
  role: Extract<WorkspaceRole, 'MEMBER' | 'ADMIN' | 'GUEST'>,
): Promise<WorkspaceMember> {
  const res = await api.post<WorkspaceMember>(`/api/workspaces/${workspaceId}/members`, { emailOrUsername, role });
  return res.data;
}

export async function createChannel(
  workspaceId: string,
  name: string,
  type: 'PUBLIC' | 'PRIVATE',
): Promise<Channel> {
  const res = await api.post<Channel>(`/api/channels/workspaces/${workspaceId}/channels`, { name, type });
  return res.data;
}

// Users must already be workspace members; returns the updated channel.
export async function addChannelMembers(channelId: string, userIds: string[]): Promise<Channel> {
  const res = await api.post<Channel>(`/api/channels/${channelId}/members`, { userIds });
  return res.data;
}

// Admins only (the server checks). Merged into the stored settings, so send just the keys that change.
export async function updateWorkspaceSettings(workspaceId: string, changes: WorkspaceSettings): Promise<void> {
  await api.patch(`/api/workspaces/${workspaceId}/settings`, changes);
}
