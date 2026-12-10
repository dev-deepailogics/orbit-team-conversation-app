import { prisma } from '@orbit/db';
import { storageDriver, storageTargetOf, uploadTo } from './storage.js';
import { deleteUnusedFiles, fileKeyFromUrl } from './storedFiles.js';
import type { StorageTarget } from './workspaceStorage.js';

/** A move that can't happen, with the HTTP status that says why. */
export class RecordingMoveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Recordings being moved right now: a second move of the same one waits for the first to finish. */
const moving = new Set<string>();

/** Thumbnails are uploaded as "thumbnail.<png|jpeg|webp>" (routes/recordings.ts); keys end with that name. */
const thumbnailFile = (fileKey: string) => {
  const ext = fileKey.split('.').pop()?.toLowerCase();
  const type = ext === 'png' || ext === 'webp' ? ext : 'jpeg';
  return { fileName: `thumbnail.${type}`, mimeType: `image/${type}` };
};

type StoredMeta = { workspaceId: string; channelId?: string; fileName: string; mimeType: string };

/** Copies a stored file into the target; null when the file is gone. A copy that comes out short is removed and refused. */
async function copyTo(target: StorageTarget, fileKey: string, meta: StoredMeta) {
  const source = await storageDriver.getFileStream(fileKey);
  if (!source) return null;
  const stored = await uploadTo(target, { stream: source.stream, ...meta });
  if (source.size && stored.fileSize !== source.size) {
    await storageDriver.deleteFile(stored.fileKey);
    throw new Error(`Copy of ${fileKey} is incomplete (${stored.fileSize} of ${source.size} bytes)`);
  }
  return stored;
}

/**
 * Moves a recording's video and thumbnail into one storage (the Orbit server, Google Drive or MEGA S4), so the clip is
 * kept there only. The new copy is made first; then, in one transaction, every record that uses the video (the clip
 * itself and any message that carries the same file) is pointed at it; only then is the old copy deleted. A failure
 * before that switch removes the new copy and leaves the clip as it was, so it never breaks or ends up stored twice.
 *
 * Sharing a clip posts its link and forwarding reuses the same stored file, so there is still one copy after a move.
 * Returns false when the recording is already stored there.
 */
export async function moveRecordingStorage(recordingId: string, target: StorageTarget): Promise<boolean> {
  if (moving.has(recordingId)) throw new RecordingMoveError(409, 'This video is already being moved. Try again in a moment.');
  moving.add(recordingId);
  const created: string[] = [];
  try {
    const recording = await prisma.recording.findUnique({ where: { id: recordingId }, include: { attachment: true } });
    if (!recording || recording.isDeleted) throw new RecordingMoveError(404, 'Recording not found');

    const videoKey = recording.attachment.fileKey;
    const thumbnailKey = fileKeyFromUrl(recording.thumbnailUrl);
    const moveVideo = storageTargetOf(videoKey) !== target;
    const moveThumbnail = !!thumbnailKey && storageTargetOf(thumbnailKey) !== target;
    if (!moveVideo && !moveThumbnail) return false;

    const meta = { workspaceId: recording.workspaceId, channelId: recording.channelId ?? undefined };
    const video = moveVideo
      ? await copyTo(target, videoKey, { ...meta, fileName: recording.attachment.fileName, mimeType: recording.attachment.fileType })
      : null;
    if (moveVideo && !video) throw new RecordingMoveError(409, "This video's file can't be found, so it can't be moved.");
    if (video) created.push(video.fileKey);

    // A lost thumbnail doesn't stop the move: the clip plays without it.
    const thumbnail = moveThumbnail ? await copyTo(target, thumbnailKey!, { ...meta, ...thumbnailFile(thumbnailKey!) }) : null;
    if (thumbnail) created.push(thumbnail.fileKey);
    if (!video && !thumbnail) return false;

    await prisma.$transaction(async (tx) => {
      const current = await tx.recording.findUnique({
        where: { id: recordingId },
        select: { isDeleted: true, thumbnailUrl: true, attachment: { select: { fileKey: true } } },
      });
      if (!current || current.isDeleted) throw new RecordingMoveError(404, 'Recording not found');
      if (current.attachment.fileKey !== videoKey || current.thumbnailUrl !== recording.thumbnailUrl) {
        throw new RecordingMoveError(409, 'This video changed while it was being moved. Try again.');
      }
      if (video) {
        await tx.attachment.updateMany({
          where: { fileKey: videoKey },
          data: { fileKey: video.fileKey, fileUrl: video.fileUrl, storageProvider: video.storageProvider },
        });
      }
      if (thumbnail) {
        await tx.recording.updateMany({ where: { thumbnailUrl: recording.thumbnailUrl }, data: { thumbnailUrl: thumbnail.fileUrl } });
      }
    });
    created.length = 0; // in use now: never cleaned up below

    // Nothing points at the old copies any more (deleteUnusedFiles checks again before deleting).
    await deleteUnusedFiles([video ? videoKey : null, thumbnail ? thumbnailKey : null]);
    return true;
  } finally {
    moving.delete(recordingId);
    await Promise.all(created.map((key) => storageDriver.deleteFile(key).catch(() => false)));
  }
}
