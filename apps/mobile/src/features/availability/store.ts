import type { UserAvailabilityRecord, UserStatus } from '@orbit/types';
import { create } from 'zustand';
import { getErrorMessage } from '@/lib/api';
import type { AvailabilityResponse } from './services/availabilityApi';
import { getCurrent, getTeam } from './services/availabilityApi';
import { isOnline, openBreakReason, presenceOf, type Presence } from './utils';

interface AvailabilityState {
  record: UserAvailabilityRecord | null;
  // Every workspace member's presence (userId -> Presence), for the dots on DM avatars.
  team: Record<string, Presence>;
  // userId -> reason of their open break (only members on break).
  breakReasons: Record<string, string>;
  // userId -> connected to Orbit (web or app) right now; the socket's ONLINE/OFFLINE, not check-in.
  online: Record<string, boolean>;
  // serverTime - Date.now(), so the worked-time clock follows the server, not a skewed phone clock.
  offsetMs: number;
  busy: boolean;
  error: string | null;
  load: () => Promise<void>;
  // Runs one of the availabilityApi actions; false if it failed or another one was still running (double tap).
  run: (call: () => Promise<AvailabilityResponse>, fallback: string) => Promise<boolean>;
  // Realtime update (e.g. changed on web, or the server's auto-checkout).
  setRecord: (record: UserAvailabilityRecord | null) => void;
  loadTeam: (workspaceId: string) => Promise<void>;
  setPresence: (userId: string, record: UserAvailabilityRecord | null) => void;
  setOnline: (userId: string, status: UserStatus) => void;
  reset: () => void;
}

const initial = { record: null, team: {}, breakReasons: {}, online: {}, offsetMs: 0, busy: false, error: null };

const withBreak = (reasons: Record<string, string>, userId: string, r: UserAvailabilityRecord | null | undefined) => {
  const next = { ...reasons };
  const reason = presenceOf(r) === 'break' ? openBreakReason(r) : undefined;
  if (reason) next[userId] = reason;
  else delete next[userId];
  return next;
};

const apply = (res: AvailabilityResponse) => ({
  record: res.availability,
  offsetMs: new Date(res.serverTime).getTime() - Date.now() || 0,
});

export const useAvailabilityStore = create<AvailabilityState>((set, get) => ({
  ...initial,

  load: async () => {
    try {
      set({ ...apply(await getCurrent()), error: null });
    } catch (err) {
      set({ error: getErrorMessage(err, 'Could not load your status') });
    }
  },

  run: async (call, fallback) => {
    if (get().busy) return false;
    set({ busy: true, error: null });
    try {
      set({ ...apply(await call()), busy: false });
      return true;
    } catch (err) {
      set({ busy: false, error: getErrorMessage(err, fallback) });
      return false;
    }
  },

  setRecord: record => set({ record }),

  loadTeam: async workspaceId => {
    try {
      const team = await getTeam(workspaceId);
      set({
        team: Object.fromEntries(team.map(t => [t.user.id, presenceOf(t.availability)])),
        breakReasons: team.reduce((acc, t) => withBreak(acc, t.user.id, t.availability), {}),
        online: Object.fromEntries(team.map(t => [t.user.id, isOnline(t.user.status)])),
      });
    } catch {
      // Dots just stay as they were; the next reconnect retries.
    }
  },

  setPresence: (userId, record) =>
    set(s => ({ team: { ...s.team, [userId]: presenceOf(record) }, breakReasons: withBreak(s.breakReasons, userId, record) })),
  setOnline: (userId, status) => set(s => ({ online: { ...s.online, [userId]: isOnline(status) } })),
  reset: () => set(initial),
}));
