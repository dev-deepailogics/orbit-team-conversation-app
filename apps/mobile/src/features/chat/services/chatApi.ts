import type { Attachment, Message, MessageSource, Reaction, VoiceMessageMeta } from '@orbit/types';
import { api } from '@/lib/api';

export interface MessagePage {
  messages: Message[]; // oldest → newest
  hasMore: boolean;
  nextCursor: string | null;
  from?: MessageSource; // the tab served: differs from the one asked for when `until` is a message on the other tab
  botsUnread?: number; // Messages tab's latest page: bot messages since the Bots tab was last looked at (its badge)
}

export const PAGE_SIZE = 30;

// `until`: first page only; reaches back to that message so the screen can jump to it.
// `from`: the conversation's Messages / Bots tab; null for every message.
export async function getMessages(
  channelId: string,
  cursor?: string | null,
  until?: string,
  from?: MessageSource | null,
): Promise<MessagePage> {
  const res = await api.get<MessagePage>(`/api/channels/${channelId}/messages`, {
    params: {
      limit: PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
      ...(until && !cursor ? { until } : {}),
      ...(from ? { from } : {}),
    },
  });
  return res.data;
}

// What /api/files/upload returns: stored on disk, but only saved to the DB once the message is sent.
// `voice` is added to a recorded voice message so the server marks it as one.
export type StagedAttachment = Pick<Attachment, 'fileUrl' | 'fileName' | 'fileType' | 'fileSize' | 'fileKey' | 'storageProvider'> & {
  voice?: VoiceMessageMeta;
};

export interface LocalFile {
  uri: string;
  name: string;
  type: string;
}

export async function uploadFile(channelId: string, file: LocalFile): Promise<StagedAttachment> {
  const form = new FormData();
  // RN's FormData takes { uri, name, type } and streams the file from disk.
  form.append('file', file as unknown as Blob);
  const res = await api.post<StagedAttachment>('/api/files/upload', form, {
    params: { channelId }, // server resolves the workspace from the channel
    headers: { 'Content-Type': 'multipart/form-data' }, // else axios JSON-encodes the form
    timeout: 0, // large files outlast the default 15s
  });
  return res.data;
}

export async function sendMessage(channelId: string, content: string, attachments: StagedAttachment[] = []): Promise<Message> {
  const res = await api.post<Message>(`/api/channels/${channelId}/messages`, { content, attachments });
  return res.data;
}

// Quoting a message from another channel is a forward: the server copies its content and files into the target.
export async function forwardMessage(channelId: string, messageId: string): Promise<Message> {
  const res = await api.post<Message>(`/api/channels/${channelId}/messages`, { quotedMessageId: messageId });
  return res.data;
}

export interface ThreadPage {
  parent: Message;
  replies: Message[]; // oldest → newest
  hasMore: boolean;
  nextCursor: string | null;
}

// Newest PAGE_SIZE replies; pass the previous page's nextCursor for the page before it.
export async function getThread(messageId: string, cursor?: string | null): Promise<ThreadPage> {
  const res = await api.get<ThreadPage>(`/api/messages/${messageId}/replies`, {
    params: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
  });
  return { ...res.data, hasMore: !!res.data.hasMore, nextCursor: res.data.nextCursor ?? null };
}

export async function sendReply(messageId: string, content: string, attachments: StagedAttachment[] = []): Promise<Message> {
  const res = await api.post<Message>(`/api/messages/${messageId}/replies`, { content, attachments });
  return res.data;
}

export async function editMessage(messageId: string, content: string): Promise<Message> {
  const res = await api.patch<Message>(`/api/messages/${messageId}`, { content });
  return res.data;
}

// Soft delete: the server keeps the row (isDeleted, content cleared) so threads and replies stay intact.
export async function deleteMessage(messageId: string): Promise<Message> {
  const res = await api.delete<{ message: Message }>(`/api/messages/${messageId}`);
  return res.data.message;
}

// Toggles: adds the reaction, or removes it if the caller already reacted with that emoji.
export async function toggleReaction(messageId: string, emoji: string): Promise<Reaction[]> {
  const res = await api.post<{ reactions: Reaction[] }>(`/api/messages/${messageId}/reactions`, { emoji });
  return res.data.reactions;
}
