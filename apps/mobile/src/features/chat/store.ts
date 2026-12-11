import { create } from 'zustand';
import type { Message, MessageSource, Reaction } from '@orbit/types';
import { getErrorMessage } from '@/lib/api';
import { botsSeenSettled, markBotsSeen, markBotsSeenSoon } from './botsSeen';
import { getMessages, getThread } from './services/chatApi';

interface ThreadState {
  parentId: string | null;
  parent: Message | null;
  replies: Message[];
  hasMore: boolean; // earlier replies not loaded yet
  nextCursor: string | null;
  isLoading: boolean;
  isLoadingOlder: boolean;
  error: string;
}

interface ChatState {
  // Only the open channel's messages are kept; reopening a channel refetches.
  channelId: string | null;
  // The open conversation's tab: Messages ('people', or 'all' when bots are shown there too) or Bots ('bots').
  from: MessageSource | null;
  botsUnread: number; // bot messages not yet seen on the Bots tab (its badge)
  messages: Message[];
  hasMore: boolean;
  nextCursor: string | null;
  isLoading: boolean;
  isLoadingOlder: boolean;
  error: string;
  typing: Record<string, string>; // userId → display name, open channel only
  thread: ThreadState;

  // focusId: a message to jump to; the first page is loaded back far enough to include it, on whichever tab it is in.
  // Also how a tab is switched: the list is reloaded for it.
  openChannel: (channelId: string, focusId?: string, from?: MessageSource | null) => Promise<void>;
  closeChannel: (channelId: string) => void;
  loadOlder: () => Promise<void>;
  receiveMessage: (m: Message) => void;
  updateMessage: (m: Message) => void;
  setReactions: (messageId: string, reactions: Reaction[]) => void;
  setTyping: (channelId: string, userId: string, name: string | null) => void;
  openThread: (parentId: string) => Promise<void>;
  loadOlderReplies: () => Promise<void>;
  closeThread: (parentId: string) => void;
  reset: () => void;
}

const emptyThread: ThreadState = {
  parentId: null,
  parent: null,
  replies: [],
  hasMore: false,
  nextCursor: null,
  isLoading: false,
  isLoadingOlder: false,
  error: '',
};
const initial = {
  channelId: null,
  from: null,
  botsUnread: 0,
  messages: [],
  hasMore: false,
  nextCursor: null,
  isLoading: false,
  isLoadingOlder: false,
  error: '',
  typing: {},
  thread: emptyThread,
};

// A message can arrive twice (HTTP response + socket echo; anonymous channels also send the author a
// masked copy and a self copy). Keep one, preferring the copy that knows it's ours.
export function addUnique(list: Message[], m: Message): Message[] {
  const i = list.findIndex(x => x.id === m.id);
  if (i === -1) return [...list, m];
  if (m.isSelf && !list[i].isSelf) return list.map((x, j) => (j === i ? m : x));
  return list;
}

const sourceOf = (m: Message): MessageSource => (m.bot ? 'bots' : 'people');
const onTab = (from: MessageSource | null) => (m: Message) => !from || from === 'all' || sourceOf(m) === from;
const showsBots = (from: MessageSource | null) => from === 'bots' || from === 'all';
// Bot messages already counted for the badge: one can arrive twice (user room + channel room).
// ponytail: grows for the session's lifetime, like useRealtime's `counted`; cap it if sessions run for days.
const countedBots = new Set<string>();
// Leaving a list with bot messages in it (switching tab or closing the conversation): they count as seen.
const leaveTab = (s: { channelId: string | null; from: MessageSource | null }) => {
  if (s.channelId && showsBots(s.from)) markBotsSeen(s.channelId);
};

const merge = (list: Message[], m: Message) =>
  list.map(x => (x.id === m.id ? { ...x, ...m, isSelf: x.isSelf || m.isSelf } : x));

const bumpReplies = (m: Message, parentId: string) =>
  m.id === parentId ? { ...m, replyCount: (m.replyCount ?? 0) + 1, latestReplyAt: new Date().toISOString() } : m;

export const useChatStore = create<ChatState>((set, get) => ({
  ...initial,

  openChannel: async (channelId, focusId, from = null) => {
    leaveTab(get());
    if (showsBots(from)) markBotsSeen(channelId);
    set({ ...initial, channelId, from, isLoading: true });
    try {
      // The Messages tab's page also brings the Bots tab's badge: count it after leaving that tab has been recorded.
      if (from === 'people') await botsSeenSettled(channelId);
      const page = await getMessages(channelId, null, focusId, from);
      if (get().channelId !== channelId || get().from !== from) return; // user already moved on
      const served = from && page.from ? page.from : from;
      if (showsBots(served) && !showsBots(from)) markBotsSeen(channelId);
      set(s => ({
        from: served,
        botsUnread: served === 'people' ? (page.botsUnread ?? s.botsUnread) : 0,
        // Keep anything the socket delivered while the first page was loading.
        messages: s.messages.filter(onTab(served)).reduce(addUnique, page.messages),
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        isLoading: false,
      }));
    } catch (err) {
      if (get().channelId !== channelId || get().from !== from) return;
      set({ isLoading: false, error: getErrorMessage(err, 'Failed to load messages') });
    }
  },

  // Guarded so a screen unmounting late can't wipe a channel opened after it.
  closeChannel: channelId => {
    if (get().channelId !== channelId) return;
    leaveTab(get());
    set(initial);
  },

  loadOlder: async () => {
    const { channelId, from, hasMore, nextCursor, isLoadingOlder, isLoading } = get();
    if (!channelId || !hasMore || isLoadingOlder || isLoading) return;
    set({ isLoadingOlder: true });
    try {
      const page = await getMessages(channelId, nextCursor, undefined, from);
      if (get().channelId !== channelId || get().from !== from) return;
      set(s => ({
        messages: s.messages.reduce(addUnique, page.messages),
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
        isLoadingOlder: false,
      }));
    } catch {
      // Silent: the user can scroll up again to retry; the visible history is unaffected.
      if (get().channelId === channelId && get().from === from) set({ isLoadingOlder: false });
    }
  },

  receiveMessage: m =>
    set(s => {
      if (m.parentMessageId) {
        const parentId = m.parentMessageId;
        const inThread = s.thread.parentId === parentId;
        // When the thread is open its reply list dedupes; otherwise each reply arrives once (socket only).
        const isNew = !inThread || !s.thread.replies.some(r => r.id === m.id);
        return {
          thread: inThread
            ? {
                ...s.thread,
                replies: addUnique(s.thread.replies, m),
                parent: s.thread.parent && isNew ? bumpReplies(s.thread.parent, parentId) : s.thread.parent,
              }
            : s.thread,
          messages: isNew ? s.messages.map(x => bumpReplies(x, parentId)) : s.messages,
        };
      }
      if (m.channelId !== s.channelId) return s;
      if (m.bot && s.from === 'people') {
        // For the other tab: badge it, once per message.
        if (countedBots.has(m.id)) return s;
        countedBots.add(m.id);
        return { botsUnread: s.botsUnread + 1 };
      }
      if (!onTab(s.from)(m)) return s;
      if (m.bot && s.channelId) markBotsSeenSoon(s.channelId); // seen as it arrives (Bots tab, or Messages showing bots)
      return { messages: addUnique(s.messages, m) };
    }),

  updateMessage: m =>
    set(s => ({
      messages: merge(s.messages, m),
      thread: {
        ...s.thread,
        replies: merge(s.thread.replies, m),
        parent: s.thread.parent?.id === m.id ? { ...s.thread.parent, ...m } : s.thread.parent,
      },
    })),

  setReactions: (messageId, reactions) => {
    const apply = (x: Message) => (x.id === messageId ? { ...x, reactions } : x);
    set(s => ({
      messages: s.messages.map(apply),
      thread: { ...s.thread, replies: s.thread.replies.map(apply), parent: s.thread.parent && apply(s.thread.parent) },
    }));
  },

  setTyping: (channelId, userId, name) =>
    set(s => {
      if (channelId !== s.channelId) return s;
      const typing = { ...s.typing };
      if (name) typing[userId] = name;
      else delete typing[userId];
      return { typing };
    }),

  openThread: async parentId => {
    const parent = get().messages.find(m => m.id === parentId) ?? null;
    set({ thread: { ...emptyThread, parentId, parent, isLoading: true } });
    try {
      const data = await getThread(parentId);
      if (get().thread.parentId !== parentId) return;
      set(s => ({
        thread: {
          ...s.thread,
          parent: data.parent,
          // keep replies that arrived live while this loaded
          replies: s.thread.replies.reduce(addUnique, data.replies),
          hasMore: data.hasMore,
          nextCursor: data.nextCursor,
          isLoading: false,
        },
      }));
    } catch (err) {
      if (get().thread.parentId !== parentId) return;
      set(s => ({ thread: { ...s.thread, isLoading: false, error: getErrorMessage(err, 'Failed to load thread') } }));
    }
  },

  loadOlderReplies: async () => {
    const { parentId, hasMore, nextCursor, isLoadingOlder, isLoading } = get().thread;
    if (!parentId || !hasMore || isLoadingOlder || isLoading) return;
    set(s => ({ thread: { ...s.thread, isLoadingOlder: true } }));
    try {
      const page = await getThread(parentId, nextCursor);
      if (get().thread.parentId !== parentId) return;
      set(s => ({
        thread: {
          ...s.thread,
          replies: s.thread.replies.reduce(addUnique, page.replies), // earlier page first, then what's already loaded
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
          isLoadingOlder: false,
        },
      }));
    } catch {
      // Silent, like channel history: scrolling up again retries, and the replies on screen are unaffected.
      if (get().thread.parentId === parentId) set(s => ({ thread: { ...s.thread, isLoadingOlder: false } }));
    }
  },

  closeThread: parentId => {
    if (get().thread.parentId === parentId) set({ thread: emptyThread });
  },

  reset: () => set(initial),
}));
