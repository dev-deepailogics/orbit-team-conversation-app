import type { Message } from '@orbit/types';
import { api } from './api';
import { isLocalFile, releaseLocalFile, uploadFile, type StagedLocalFile } from './fileUpload';

export interface MessageEdit {
  content: string;
  /** Files picked while editing: only held in the browser until now. */
  added: StagedLocalFile[];
  /** Ids of the message's existing files the user took off. */
  removedIds: string[];
}

/**
 * Saves an edit: uploads the newly picked files, then sends the new text with them and the removals in one request,
 * so a failed upload leaves the message untouched. Throws the upload or request error for the caller to show.
 */
export async function saveMessageEdit(
  message: Pick<Message, 'id' | 'channelId'>,
  edit: MessageEdit,
  onProgress?: (percent: number) => void,
): Promise<Message> {
  const uploaded = [];
  for (let i = 0; i < edit.added.length; i++) {
    const local = edit.added[i];
    if (!isLocalFile(local)) continue;
    uploaded.push(
      await uploadFile(local.localFile, {
        workspaceId: local.workspaceId || undefined,
        channelId: message.channelId,
        onProgress: (p) => onProgress?.(Math.round(((i + p / 100) / edit.added.length) * 100)),
      }),
    );
  }
  const res = await api.patch<Message>(`/api/messages/${message.id}`, {
    content: edit.content,
    attachments: uploaded,
    removeAttachmentIds: edit.removedIds,
  });
  edit.added.forEach(releaseLocalFile);
  return res.data;
}
