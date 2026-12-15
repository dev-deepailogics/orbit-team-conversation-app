import { create } from 'zustand';
import { Workspace, Channel, Message, MessagePoll, MessageSource } from '@orbit/types';
import { markBotsSeen, markBotsSeenSoon } from '@/lib/botsSeen';
import { usePrefsStore } from './prefsStore';

export interface ThreadPage {
  hasMore: boolean;
  nextCursor: string | null;
}

export interface TypingUser {
  userId: string;
  username: string;
}

/** Where the open channel's loaded messages continue from (older messages load as the user scrolls up). */
export interface MessagesPage {
  hasMore: boolean;
  nextCursor: string | null;
}

/**
 * A message this user sent that the server hasn't confirmed yet. Shown at the end of its conversation straight away,
 * as "sending", then swapped for the real message (matched by clientId, which the server echoes back) or marked
 * "failed" with a retry. Kept per conversation, so switching away and back still shows it.
 */
export interface PendingMessage {
  clientId: string;
  channelId: string;
  /** Set for a thread reply. */
  parentMessageId: string | null;
  content: string;
  /** Already uploaded (staged), so a retry sends the same files. */
  attachments: NonNullable<Message['attachments']>;
  quotedMessage: Message | null;
  createdAt: string;
  status: 'sending' | 'failed';
  error?: string;
}

interface ChatState {
  currentWorkspace: Workspace | null;
  channels: Channel[];
  currentChannel: Channel | null;
  /** The open channel's loaded messages, oldest first. Always the open channel's: see setCurrentChannel. */
  messages: Message[];
  /**
   * Which tab of the open conversation `messages` holds: Messages ("people", or "all" when bots are shown there too) or
   * Bots ("bots"). Null when nothing is open.
   */
  messagesFrom: MessageSource | null;
  /** Bot messages in the open conversation not yet seen on its Bots tab (the tab's badge). */
  botsUnread: number;
  messagesHasMore: boolean;
  messagesCursor: string | null;
  /** The open channel's first page hasn't arrived and there was nothing cached to show meanwhile. */
  messagesLoading: boolean;
  pendingMessages: PendingMessage[];
  activeThread: Message | null;
  threadReplies: Message[];
  threadHasMore: boolean;
  threadNextCursor: string | null;
  /** The open thread's first page of replies hasn't arrived yet (drives the thread skeleton). */
  threadLoading: boolean;
  // Who is typing per channel, keyed by user id (typing:stop only carries the id, not the name)
  typingUsers: { [channelId: string]: TypingUser[] };
  unreadCounts: { [channelId: string]: number };
  /** When each conversation last had a top-level message (epoch ms); drives "recent" sidebar sorting. */
  lastActivity: { [channelId: string]: number };

  setCurrentWorkspace: (workspace: Workspace | null) => void;
  setChannels: (channels: Channel[]) => void;
  updateChannel: (channel: Channel) => void;
  setCurrentChannel: (channel: Channel | null) => void;
  setMessages: (messages: Message[]) => void;
  /** The server's count for the Bots tab badge, from the Messages tab's latest page. */
  setBotsUnread: (channelId: string, count: number) => void;
  /** Switch the open conversation's tab: shows that tab's last known messages (if any) until its latest page loads. */
  setMessagesFrom: (from: MessageSource) => void;
  /**
   * The latest page of `channelId`'s messages (tab `from`) from the server. Ignored if another channel or tab is open by
   * now. Replaces what is shown (e.g. the cached copy, which may hold edits or deletions since), keeping messages that
   * arrived live while it was on its way.
   */
  setMessagesPage: (channelId: string, from: MessageSource | null, latest: Message[], page: MessagesPage) => void;
  /** Loading `channelId`'s messages failed: stop showing the loading state (keeps whatever is shown). */
  endMessagesLoading: (channelId: string, from: MessageSource | null) => void;
  /** An older page of `channelId`'s messages; ignored if another channel or tab is open by now. */
  prependMessages: (channelId: string, from: MessageSource | null, olderMessages: Message[], page: MessagesPage) => void;
  addMessage: (message: Message) => void;
  updateMessage: (message: Message) => void;
  /** New poll results (from a vote response or a poll:updated broadcast). */
  applyPollUpdate: (messageId: string, poll: MessagePoll) => void;
  /** New reactions for a message, wherever it's shown: the channel, a thread's replies, or the open thread's parent. */
  applyReactions: (messageId: string, reactions: Message['reactions']) => void;
  setActiveThread: (message: Message | null) => void;
  // threadId: the thread these replies were fetched for; ignored if the open thread has changed since.
  // page: whether older replies exist and where to continue from (replies load newest-first, like channel messages)
  setThreadReplies: (replies: Message[], threadId?: string, page?: ThreadPage) => void;
  prependThreadReplies: (older: Message[], threadId: string, page: ThreadPage) => void;
  addThreadReply: (reply: Message) => void;
  setTypingUser: (channelId: string, user: TypingUser, isTyping: boolean) => void;
  incrementUnread: (messageId: string, channelId: string) => void;
  clearUnread: (channelId: string) => void;
  /** Replace all counts with the server's (the open channel stays at 0). */
  setUnreadCounts: (counts: { [channelId: string]: number }) => void;
  setLastActivity: (activity: { [channelId: string]: number }) => void;
  /** Record a new message's time; never moves a conversation's time backwards (messages arrive twice, out of order). */
  bumpActivity: (channelId: string, at: number) => void;
  removeAttachment: (fileId: string) => void;
  addPending: (pending: PendingMessage) => void;
  updatePending: (clientId: string, patch: Partial<Pick<PendingMessage, 'status' | 'error' | 'attachments'>>) => void;
  removePending: (clientId: string) => void;
  reset: () => void;
}

// Thread replies already counted, so a reply delivered twice doesn't bump a reply count twice (bounded, oldest dropped)
const countedReplyIds = new Set<string>();

// The newest messages of recently open channels, so switching back shows them at once while the latest page loads,
// instead of a blank (or the previous channel's) list. Only the newest page is kept: the latest page then replaces all
// of it, so nothing stale (an edit or deletion made while away) outlives the refresh. Bounded; least recent dropped.
interface CachedChannel extends MessagesPage {
  messages: Message[];
}
const CHANNEL_CACHE_SIZE = 30;
const CACHED_MESSAGES = 30;
const channelCache = new Map<string, CachedChannel>();
const cacheChannel = (channelId: string, messages: Message[], page: MessagesPage) => {
  const trimmed = messages.length > CACHED_MESSAGES;
  const kept = trimmed ? messages.slice(-CACHED_MESSAGES) : messages;
  channelCache.delete(channelId); // re-insert so it becomes the most recent
  channelCache.set(channelId, {
    messages: kept,
    hasMore: trimmed || page.hasMore,
    nextCursor: trimmed ? kept[0].id : page.nextCursor,
  });
  if (channelCache.size > CHANNEL_CACHE_SIZE) channelCache.delete(channelCache.keys().next().value as string);
};

// Bot messages already counted for the Bots tab badge (a message can arrive more than once); bounded, oldest dropped
const countedBotIds = new Set<string>();

export const messageSource = (m: Message): MessageSource => (m.bot ? 'bots' : 'people');
/** What the Messages tab lists: people's messages, plus bots' for someone who chose to see them there too. */
export const messagesTabSource = (): MessageSource => (usePrefsStore.getState().botsInMessages ? 'all' : 'people');
// Each list is cached on its own: they hold different messages and page from different cursors.
const cacheKey = (channelId: string, from: MessageSource | null) =>
  from === 'people' || !from ? channelId : `${channelId}:${from}`;

// Leaving the shown list for another channel or tab: keep what it showed, show the new one's last known messages (if
// any) while its latest page loads. Never one list's messages under another's name.
const showList = (state: ChatState, channel: Channel | null, from: MessageSource | null): Partial<ChatState> => {
  // Leaving or opening a list with bot messages in it: they count as seen
  const showsBots = (f: MessageSource | null) => f === 'bots' || f === 'all';
  if (state.currentChannel && showsBots(state.messagesFrom)) markBotsSeen(state.currentChannel.id);
  if (channel && showsBots(from)) markBotsSeen(channel.id);
  if (state.currentChannel && !state.messagesLoading) {
    cacheChannel(cacheKey(state.currentChannel.id, state.messagesFrom), state.messages, {
      hasMore: state.messagesHasMore,
      nextCursor: state.messagesCursor,
    });
  }
  const cached = channel ? channelCache.get(cacheKey(channel.id, from)) : undefined;
  return {
    messagesFrom: from,
    messages: cached?.messages ?? [],
    messagesHasMore: cached?.hasMore ?? false,
    messagesCursor: cached?.nextCursor ?? null,
    messagesLoading: !!channel && !cached,
    botsUnread: from !== 'people' || channel?.id !== state.currentChannel?.id ? 0 : state.botsUnread,
  };
};
const isShown = (state: ChatState, channelId: string, from: MessageSource | null) =>
  state.currentChannel?.id === channelId && state.messagesFrom === from;

const withoutPending = (pending: PendingMessage[], clientId?: string) =>
  clientId && pending.some((p) => p.clientId === clientId) ? pending.filter((p) => p.clientId !== clientId) : pending;

export const useChatStore = create<ChatState>((set) => ({
  currentWorkspace: null,
  channels: [],
  currentChannel: null,
  messages: [],
  messagesFrom: null,
  botsUnread: 0,
  messagesHasMore: false,
  messagesCursor: null,
  messagesLoading: false,
  pendingMessages: [],
  activeThread: null,
  threadReplies: [],
  threadHasMore: false,
  threadNextCursor: null,
  threadLoading: false,
  typingUsers: {},
  unreadCounts: {},
  lastActivity: {},

  reset: () => {
    channelCache.clear(); // another account may sign in next: nothing of this one's may show
    set({
      currentWorkspace: null,
      channels: [],
      currentChannel: null,
      messages: [],
      messagesFrom: null,
      botsUnread: 0,
      messagesHasMore: false,
      messagesCursor: null,
      messagesLoading: false,
      pendingMessages: [],
      activeThread: null,
      threadReplies: [],
      threadHasMore: false,
      threadNextCursor: null,
      threadLoading: false,
      typingUsers: {},
      unreadCounts: {},
      lastActivity: {},
    });
  },

  setCurrentWorkspace: (workspace) => set({ currentWorkspace: workspace }),
  setChannels: (channels) => set({ channels }),
  updateChannel: (channel) =>
    set((state) => ({
      channels: state.channels.map((c) => (c.id === channel.id ? channel : c)),
      currentChannel: state.currentChannel?.id === channel.id ? channel : state.currentChannel,
    })),
  setCurrentChannel: (channel) =>
    set((state) => {
      const base = {
        currentChannel: channel,
        activeThread: null,
        threadLoading: false,
        unreadCounts: channel ? { ...state.unreadCounts, [channel.id]: 0 } : state.unreadCounts,
      };
      if (state.currentChannel?.id === channel?.id) return base;
      // Every conversation opens on its Messages tab
      return { ...base, ...showList(state, channel, channel ? messagesTabSource() : null) };
    }),
  setBotsUnread: (channelId, count) =>
    set((state) => (isShown(state, channelId, 'people') ? { botsUnread: count } : state)),
  setMessagesFrom: (from) =>
    set((state) =>
      !state.messagesFrom || state.messagesFrom === from ? state : showList(state, state.currentChannel, from),
    ),
  setUnreadCounts: (counts) =>
    set((state) => ({
      unreadCounts: state.currentChannel ? { ...counts, [state.currentChannel.id]: 0 } : counts,
    })),
  setLastActivity: (activity) => set({ lastActivity: activity }),
  bumpActivity: (channelId, at) =>
    set((state) =>
      (state.lastActivity[channelId] ?? 0) >= at ? state : { lastActivity: { ...state.lastActivity, [channelId]: at } },
    ),
  setMessages: (messages) => set({ messages }),

  setMessagesPage: (channelId, from, latest, page) =>
    set((state) => {
      if (!isShown(state, channelId, from)) return state;
      const latestIds = new Set(latest.map((m) => m.id));
      // Messages that arrived live while the page was on its way are newer than it, so they aren't in it. (Without a
      // newest message to compare with, only what arrived since the switch, i.e. nothing from a cached copy, counts.)
      const newestAt = latest.length > 0 ? latest[latest.length - 1].createdAt : null;
      const arrived = newestAt
        ? state.messages.filter((m) => !latestIds.has(m.id) && m.createdAt > newestAt)
        : state.messagesLoading
          ? state.messages
          : [];
      return {
        messages: [...latest, ...arrived],
        messagesHasMore: page.hasMore,
        messagesCursor: page.nextCursor,
        messagesLoading: false,
      };
    }),

  endMessagesLoading: (channelId, from) =>
    set((state) => (isShown(state, channelId, from) && state.messagesLoading ? { messagesLoading: false } : state)),

  prependMessages: (channelId, from, olderMessages, page) =>
    set((state) => {
      if (!isShown(state, channelId, from)) return state;
      const existingIds = new Set(state.messages.map((m) => m.id));
      const uniqueOlder = olderMessages.filter((m) => !existingIds.has(m.id));
      return {
        messages: [...uniqueOlder, ...state.messages],
        messagesHasMore: page.hasMore,
        messagesCursor: page.nextCursor,
      };
    }),

  addMessage: (message) =>
    set((state) => {
      // The sender's own copy replaces its "sending" placeholder, wherever that is shown
      const pendingMessages = withoutPending(state.pendingMessages, message.clientId);
      const inChannel = !message.channelId || message.channelId === state.currentChannel?.id;
      const isBot = messageSource(message) === 'bots';
      // A bot message for the open conversation's other tab: badge the Bots tab (once per message)
      if (inChannel && isBot && state.messagesFrom === 'people' && !countedBotIds.has(message.id)) {
        countedBotIds.add(message.id);
        if (countedBotIds.size > 1000) countedBotIds.delete(countedBotIds.values().next().value as string);
        return { pendingMessages, botsUnread: state.botsUnread + 1 };
      }
      const belongsHere =
        inChannel &&
        (!state.messagesFrom || state.messagesFrom === 'all' || messageSource(message) === state.messagesFrom);
      if (!belongsHere || state.messages.some((m) => m.id === message.id)) {
        return pendingMessages === state.pendingMessages ? state : { pendingMessages };
      }
      // Seen as it arrives on the Bots tab (or in Messages, when bots are shown there)
      if (isBot && state.currentChannel) markBotsSeenSoon(state.currentChannel.id);
      return { messages: [...state.messages, message], pendingMessages };
    }),

  updateMessage: (message) =>
    set((state) => ({
      // Edit/pin/delete payloads don't carry the poll, so keep the one already shown
      messages: state.messages.map((m) =>
        m.id !== message.id ? m : message.poll === undefined && m.poll ? { ...message, poll: m.poll } : message,
      ),
      threadReplies: state.threadReplies.map((r) => (r.id === message.id ? message : r)),
      activeThread: state.activeThread?.id === message.id ? { ...state.activeThread, ...message } : state.activeThread,
    })),

  applyPollUpdate: (messageId, poll) =>
    set((state) => {
      const isTarget = (m: Message | null): m is Message => !!m?.poll && m.id === messageId;
      if (!state.messages.some(isTarget) && !isTarget(state.activeThread)) return state;
      // A broadcast carries no "my votes" (it goes to everyone): keep this viewer's own choice
      const withPoll = (m: Message): Message => ({ ...m, poll: { ...poll, myVotes: poll.myVotes ?? m.poll?.myVotes } });
      return {
        messages: state.messages.map((m) => (isTarget(m) ? withPoll(m) : m)),
        activeThread: isTarget(state.activeThread) ? withPoll(state.activeThread) : state.activeThread,
      };
    }),

  applyReactions: (messageId, reactions) =>
    set((state) => {
      const apply = (m: Message) => (m.id === messageId ? { ...m, reactions } : m);
      return {
        messages: state.messages.map(apply),
        threadReplies: state.threadReplies.map(apply),
        activeThread: state.activeThread && apply(state.activeThread),
      };
    }),

  removeAttachment: (fileId) =>
    set((state) => ({
      messages: state.messages.map((m) => ({
        ...m,
        attachments: m.attachments?.filter((a) => a.id !== fileId),
      })),
      threadReplies: state.threadReplies.map((r) => ({
        ...r,
        attachments: r.attachments?.filter((a) => a.id !== fileId),
      })),
      activeThread: state.activeThread
        ? {
            ...state.activeThread,
            attachments: state.activeThread.attachments?.filter((a) => a.id !== fileId),
          }
        : null,
    })),

  setActiveThread: (message) =>
    set((state) => ({
      activeThread: message,
      // Opening a different thread (or closing it): drop the previous thread's replies right away instead of showing
      // them under the new parent until its own replies finish loading (setThreadReplies ends the loading state)
      ...(state.activeThread?.id === message?.id
        ? {}
        : { threadReplies: [], threadHasMore: false, threadNextCursor: null, threadLoading: !!message }),
    })),
  setThreadReplies: (replies, threadId, page) =>
    set((state) => {
      // A slow response for a thread that is no longer open must not overwrite the one that is
      if (threadId && state.activeThread?.id !== threadId) return state;
      return {
        threadReplies: replies,
        threadHasMore: page?.hasMore ?? false,
        threadNextCursor: page?.nextCursor ?? null,
        threadLoading: false,
      };
    }),
  prependThreadReplies: (older, threadId, page) =>
    set((state) => {
      if (state.activeThread?.id !== threadId) return state;
      const have = new Set(state.threadReplies.map((r) => r.id));
      return {
        threadReplies: [...older.filter((r) => !have.has(r.id)), ...state.threadReplies],
        threadHasMore: page.hasMore,
        threadNextCursor: page.nextCursor,
      };
    }),

  addThreadReply: (reply) =>
    set((state) => {
      const pendingMessages = withoutPending(state.pendingMessages, reply.clientId);
      // A reply can arrive more than once (the HTTP response plus the socket echo, anonymous channels send two copies)
      if (countedReplyIds.has(reply.id)) {
        return pendingMessages === state.pendingMessages ? state : { pendingMessages };
      }
      countedReplyIds.add(reply.id);
      if (countedReplyIds.size > 1000) countedReplyIds.delete(countedReplyIds.values().next().value as string);

      // Every thread reply in the workspace reaches this client, so only add it to the open thread's list when it is
      // a reply to that thread; the reply count on the parent message is bumped either way.
      const inOpenThread =
        state.activeThread?.id === reply.parentMessageId && !state.threadReplies.some((r) => r.id === reply.id);
      return {
        pendingMessages,
        threadReplies: inOpenThread ? [...state.threadReplies, reply] : state.threadReplies,
        messages: state.messages.map((m) =>
          m.id === reply.parentMessageId ? { ...m, replyCount: (m.replyCount || 0) + 1 } : m
        ),
      };
    }),

  setTypingUser: (channelId, user, isTyping) =>
    set((state) => {
      const existing = state.typingUsers[channelId] || [];
      const others = existing.filter((u) => u.userId !== user.userId);
      // Nothing to change when removing someone who isn't listed (avoids a re-render for every stop event)
      if (!isTyping && others.length === existing.length) return state;
      const updated = isTyping ? [...others, user] : others;
      return {
        typingUsers: {
          ...state.typingUsers,
          [channelId]: updated,
        },
      };
    }),

  incrementUnread: (messageId: string, channelId: string) =>
    set((state) => {
      // If message was already processed, do not increment again
      if ((state as any)._seenMessageIds?.has(messageId)) {
        return state;
      }
      const seen = new Set((state as any)._seenMessageIds || []);
      seen.add(messageId);

      return {
        _seenMessageIds: seen,
        unreadCounts: {
          ...state.unreadCounts,
          [channelId]: (state.unreadCounts[channelId] || 0) + 1,
        },
      };
    }),

  addPending: (pending) => set((state) => ({ pendingMessages: [...state.pendingMessages, pending] })),

  updatePending: (clientId, patch) =>
    set((state) =>
      state.pendingMessages.some((p) => p.clientId === clientId)
        ? { pendingMessages: state.pendingMessages.map((p) => (p.clientId === clientId ? { ...p, ...patch } : p)) }
        : state,
    ),

  removePending: (clientId) =>
    set((state) => {
      const pendingMessages = withoutPending(state.pendingMessages, clientId);
      return pendingMessages === state.pendingMessages ? state : { pendingMessages };
    }),

  clearUnread: (channelId) =>
    set((state) => ({
      unreadCounts: {
        ...state.unreadCounts,
        [channelId]: 0,
      },
    })),
}));
