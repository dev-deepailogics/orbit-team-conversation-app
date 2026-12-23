import { create } from 'zustand';
import type { Message } from '@orbit/types';
import { api } from './api';
import { discardStagedUpload } from './stagedUploads';
import { isLocalFile, releaseLocalFile, uploadFile } from './fileUpload';
import { loadOutbox, saveOutbox } from './drafts';
import { MIN_BAR } from './voice';
import { useChatStore, type PendingMessage } from '../stores/chatStore';

/**
 * Sending messages and thread replies. A message shows in its conversation the moment it is sent, as "sending"; when the
 * server confirms it, the real message takes its place (matched by clientId, echoed back in both the response and the
 * live broadcast, whichever comes first). If it can't be sent it stays, marked "failed", with retry and discard.
 */

// Past this a send counts as failed (it can still be retried). Without it a hung request would show "sending" forever.
const SEND_TIMEOUT_MS = 30_000;

export interface OutgoingMessage {
  channelId: string;
  /** Set for a thread reply. */
  parentMessageId?: string | null;
  content: string;
  attachments?: PendingMessage['attachments'];
  quotedMessage?: Message | null;
}

/**
 * Upload progress (0-100) of the files of messages being sent, by message clientId then position in its attachments.
 * Kept apart from the message so a progress tick doesn't re-save the outbox.
 */
export const useUploadProgress = create<{ byClient: Record<string, Record<number, number>> }>(() => ({ byClient: {} }));
const setProgress = (clientId: string, index: number, percent: number) =>
  useUploadProgress.setState((s) => ({ byClient: { ...s.byClient, [clientId]: { ...s.byClient[clientId], [index]: percent } } }));
const clearProgress = (clientId: string) =>
  useUploadProgress.setState((s) => {
    if (!(clientId in s.byClient)) return s;
    const { [clientId]: _gone, ...rest } = s.byClient;
    return { byClient: rest };
  });

// One queue per conversation (channel, or thread), so messages sent in quick succession arrive in the order written.
const queues = new Map<string, Promise<void>>();

const newClientId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** The voice-message fields of a staged clip, to carry onto the uploaded file that replaces it. */
const voiceFields = (a: { isVoiceMessage?: boolean; durationMs?: number | null; waveform?: number[] }) =>
  a.isVoiceMessage ? { isVoiceMessage: true, durationMs: a.durationMs, waveform: a.waveform } : {};

/** An attachment as the server expects it: a voice message also names its length and waveform in `voice`. */
const toWire = (a: PendingMessage['attachments'][number]) =>
  a.isVoiceMessage && a.durationMs
    ? { ...a, voice: { durationMs: Math.round(a.durationMs), waveform: a.waveform?.length ? a.waveform : [MIN_BAR] } }
    : a;

const findPending = (clientId: string) => useChatStore.getState().pendingMessages.find((p) => p.clientId === clientId);

async function deliver(pending: PendingMessage) {
  // Discarded while it waited its turn
  if (!findPending(pending.clientId)) return;
  const url = pending.parentMessageId
    ? `/api/messages/${pending.parentMessageId}/replies`
    : `/api/channels/${pending.channelId}/messages`;
  try {
    // Files picked in the composer are only uploaded now that the message is really being sent. Each one that is done
    // replaces its local entry in the pending message, so a retry doesn't upload it twice.
    let attachments = pending.attachments;
    clearProgress(pending.clientId);
    for (let i = 0; i < attachments.length; i++) {
      const local = attachments[i] as unknown;
      if (!isLocalFile(local)) continue;
      setProgress(pending.clientId, i, 0);
      const uploaded = await uploadFile(local.localFile, {
        workspaceId: local.workspaceId || undefined,
        channelId: pending.channelId,
        voice: local.isVoiceMessage,
        onProgress: (percent) => setProgress(pending.clientId, i, percent),
      });
      releaseLocalFile(local);
      attachments = attachments.map((a, j) => (j === i ? ({ ...uploaded, ...voiceFields(a) } as any) : a));
      useChatStore.getState().updatePending(pending.clientId, { attachments });
    }
    const res = await api.post<Message>(
      url,
      {
        content: pending.content,
        attachments: attachments.map(toWire),
        quotedMessageId: pending.quotedMessage?.id,
        clientId: pending.clientId,
      },
      { timeout: SEND_TIMEOUT_MS },
    );
    const message: Message = { ...res.data, clientId: pending.clientId };
    const store = useChatStore.getState();
    if (pending.parentMessageId) store.addThreadReply(message);
    else store.addMessage(message);
    // Also when the message wasn't added here (its conversation isn't open): it is no longer pending either way
    store.removePending(pending.clientId);
    clearProgress(pending.clientId);
  } catch (err: any) {
    clearProgress(pending.clientId);
    const error =
      err?.response?.data?.error || (err?.code === 'ECONNABORTED' ? 'Timed out' : !err?.response ? 'No connection' : 'Not sent');
    useChatStore.getState().updatePending(pending.clientId, { status: 'failed', error });
  }
}

function enqueue(pending: PendingMessage) {
  const key = pending.parentMessageId ?? pending.channelId;
  const next = (queues.get(key) ?? Promise.resolve()).then(() => deliver(pending));
  queues.set(key, next);
  next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  });
}

// Unsent messages are saved on this device for the signed-in user, so a reload or closed tab doesn't lose them
let outboxUserId: string | null = null;
if (typeof window !== 'undefined') {
  useChatStore.subscribe((state, prev) => {
    if (outboxUserId && state.pendingMessages !== prev.pendingMessages) saveOutbox(outboxUserId, state.pendingMessages);
  });
}

/**
 * Bring back this user's messages that were never confirmed (the page was reloaded or closed meanwhile), as failed: the
 * user decides whether to send them again (a resend the server already has is not posted twice; see sendOnce).
 */
export function restoreOutbox(userId: string) {
  outboxUserId = userId;
  const store = useChatStore.getState();
  const known = new Set(store.pendingMessages.map((p) => p.clientId));
  for (const saved of loadOutbox<PendingMessage>(userId)) {
    if (!saved?.clientId || !saved.channelId || known.has(saved.clientId)) continue;
    // Files that were never uploaded lived only in the closed page's memory: they can't come back
    const attachments = (saved.attachments ?? []).filter((a) => !!a.fileKey);
    if (!saved.content?.trim() && attachments.length === 0) continue;
    store.addPending({
      ...saved,
      attachments,
      status: 'failed',
      error: saved.status === 'sending' ? 'Interrupted' : saved.error,
    });
  }
}

/** Show the message at once and send it. */
export function sendMessage(outgoing: OutgoingMessage) {
  const pending: PendingMessage = {
    clientId: newClientId(),
    channelId: outgoing.channelId,
    parentMessageId: outgoing.parentMessageId ?? null,
    content: outgoing.content,
    attachments: outgoing.attachments ?? [],
    quotedMessage: outgoing.quotedMessage ?? null,
    createdAt: new Date().toISOString(),
    status: 'sending',
  };
  useChatStore.getState().addPending(pending);
  enqueue(pending);
}

/** Send a failed message again. */
export function retryMessage(clientId: string) {
  const pending = findPending(clientId);
  if (!pending || pending.status !== 'failed') return;
  useChatStore.getState().updatePending(clientId, { status: 'sending', error: undefined });
  enqueue(pending);
}

/** Drop a failed message, and the files uploaded for it. */
export function discardMessage(clientId: string) {
  const pending = findPending(clientId);
  if (!pending || pending.status !== 'failed') return;
  useChatStore.getState().removePending(clientId);
  pending.attachments.forEach((a) => {
    releaseLocalFile(a);
    discardStagedUpload(a);
  });
}
