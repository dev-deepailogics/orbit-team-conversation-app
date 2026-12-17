import { api } from './api';

/**
 * The composer uploads a file as soon as it is picked. When it is removed before the message is sent, tell the server
 * to delete it right away instead of leaving it in storage until the staged-upload cleanup. Best effort: if this fails,
 * that cleanup still removes it later.
 */
export function discardStagedUpload(attachment: { fileKey?: string } | null | undefined) {
  if (!attachment?.fileKey) return;
  api.delete('/api/files/staged', { params: { fileKey: attachment.fileKey } }).catch(() => {});
}
