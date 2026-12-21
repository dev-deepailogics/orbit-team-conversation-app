import { useEffect } from 'react';
import { create } from 'zustand';
import type { UserGroup } from '@orbit/types';
import { api } from '../lib/api';
import { getSocket } from '../lib/socket';
import { useAuthStore } from './authStore';

interface UserGroupState {
  /** Loaded groups per workspace id. A workspace missing here hasn't been loaded yet. */
  byWorkspace: Record<string, UserGroup[]>;
  /** Handles of the groups the signed-in user belongs to, across the loaded workspaces. */
  myHandles: string[];
  load: (workspaceId: string) => Promise<void>;
}

const NONE: UserGroup[] = [];
const inFlight = new Map<string, Promise<void>>();

export const useUserGroupStore = create<UserGroupState>((set, get) => ({
  byWorkspace: {},
  myHandles: [],
  // One request per workspace at a time: several components asking at once (composer, thread, settings) share it.
  load: (workspaceId) => {
    const pending = inFlight.get(workspaceId);
    if (pending) return pending;
    const request = api
      .get<UserGroup[]>(`/api/workspaces/${workspaceId}/user-groups`)
      .then(({ data }) => {
        const byWorkspace = { ...get().byWorkspace, [workspaceId]: data };
        const me = useAuthStore.getState().user?.id;
        const myHandles = me
          ? Object.values(byWorkspace).flatMap((groups) => groups.filter((g) => g.memberIds.includes(me)).map((g) => g.handle))
          : [];
        set({ byWorkspace, myHandles });
      })
      // Groups are an extra: if they can't be loaded, mentions and channels keep working without them.
      .catch(() => undefined)
      .finally(() => inFlight.delete(workspaceId));
    inFlight.set(workspaceId, request);
    return request;
  },
}));

/** Events after which a workspace's groups may have changed (edited, or a member removed / made a guest). */
const REFRESH_EVENTS = ['user_groups:changed', 'workspace:member_removed', 'workspace:member_role_updated'];

/**
 * The user groups of a workspace, loaded on first use and kept fresh. Empty until loaded (and for guests, who can't
 * see groups).
 */
export function useUserGroups(workspaceId?: string | null): UserGroup[] {
  const groups = useUserGroupStore((s) => (workspaceId ? s.byWorkspace[workspaceId] : undefined)) ?? NONE;
  const load = useUserGroupStore((s) => s.load);
  const userId = useAuthStore((s) => s.user?.id);

  useEffect(() => {
    if (!workspaceId || !userId) return;
    void load(workspaceId);
    const socket = getSocket(userId, workspaceId);
    const refresh = (payload?: { workspaceId?: string }) => {
      if (!payload?.workspaceId || payload.workspaceId === workspaceId) void load(workspaceId);
    };
    for (const event of REFRESH_EVENTS) socket.on(event, refresh);
    return () => {
      for (const event of REFRESH_EVENTS) socket.off(event, refresh);
    };
  }, [workspaceId, userId, load]);

  return groups;
}
