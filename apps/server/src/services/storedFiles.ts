import { prisma } from '@orbit/db';
import { INTERNAL_FILE_PREFIX } from './attachments.js';
import { storageDriver } from './storage.js';

/** The storage key behind an internal file URL ("/api/files/download/<key>"); null for anything else. */
export const fileKeyFromUrl = (url?: string | null) =>
  url?.startsWith(INTERNAL_FILE_PREFIX) ? decodeURIComponent(url.slice(INTERNAL_FILE_PREFIX.length)) : null;

/**
 * Deletes stored files (local, Google Drive or MEGA) that nothing in Orbit uses any more. Call it AFTER the records
 * that used them were deleted or marked deleted. A file stays while anything still points at it: another live
 * attachment (a forwarded copy, the same upload sent twice), a live recording's thumbnail, or a profile/bot picture.
 * Best effort: a file that can't be deleted now is logged and left, never blocking the delete that called this.
 */
export async function deleteUnusedFiles(fileKeys: Iterable<string | null | undefined>): Promise<number> {
  let deleted = 0;
  for (const fileKey of new Set(fileKeys)) {
    if (!fileKey || /^https?:\/\//i.test(fileKey)) continue; // external links were never stored by Orbit
    const url = INTERNAL_FILE_PREFIX + fileKey;
    const [records, thumbnail, userPicture, botPicture] = await Promise.all([
      prisma.attachment.count({ where: { fileKey, isDeleted: false } }),
      prisma.recording.count({ where: { thumbnailUrl: url, isDeleted: false } }),
      prisma.user.count({ where: { avatarUrl: url } }),
      prisma.botApp.count({ where: { avatarUrl: url } }),
    ]);
    if (records + thumbnail + userPicture + botPicture > 0) continue;
    try {
      if (await storageDriver.deleteFile(fileKey)) deleted += 1;
    } catch (err) {
      console.error(`Could not delete stored file ${fileKey}:`, (err as Error)?.message);
    }
  }
  return deleted;
}
