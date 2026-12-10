import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { pushRecent } from './utils';

// Search text isn't a secret; per workspace, like web's orbit_recent_searches:<id>.
const key = (workspaceId: string) => `orbit_recent_searches:${workspaceId}`;

interface RecentSearchState {
  workspaceId: string | null;
  recent: string[];
  load: (workspaceId: string) => Promise<void>;
  add: (query: string) => void;
  clear: () => void;
}

export const useRecentSearchStore = create<RecentSearchState>((set, get) => ({
  workspaceId: null,
  recent: [],

  load: async workspaceId => {
    set({ workspaceId, recent: [] });
    try {
      const parsed = JSON.parse((await AsyncStorage.getItem(key(workspaceId))) ?? '[]');
      // A workspace switch during the read wins.
      if (get().workspaceId === workspaceId && Array.isArray(parsed)) {
        set({ recent: parsed.filter((q): q is string => typeof q === 'string') });
      }
    } catch {
      // Unreadable storage just means no recents.
    }
  },

  add: query => {
    const { workspaceId, recent } = get();
    if (!workspaceId) return;
    const next = pushRecent(recent, query);
    set({ recent: next });
    AsyncStorage.setItem(key(workspaceId), JSON.stringify(next)).catch(() => {});
  },

  clear: () => {
    const { workspaceId } = get();
    set({ recent: [] });
    if (workspaceId) AsyncStorage.removeItem(key(workspaceId)).catch(() => {});
  },
}));
