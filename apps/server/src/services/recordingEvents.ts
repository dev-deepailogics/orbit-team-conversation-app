import { prisma, Prisma } from '@orbit/db';
import { emitToPublicChannel } from './permissions.js';

/** What every recording response and event carries. */
export const RECORDING_INCLUDE = {
  attachment: true,
  creator: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
  channel: { select: { id: true, name: true, type: true } },
} satisfies Prisma.RecordingInclude;

export type RecordingWithChannel = Prisma.RecordingGetPayload<{ include: typeof RECORDING_INCLUDE }>;

/**
 * Realtime fan-out. Private/DM recordings go only to their channel room; only workspace-wide and
 * public-channel recordings are announced to the whole workspace (the Video Library listens there).
 */
export function broadcastRecording(io: any, event: string, recording: RecordingWithChannel) {
  if (!io) return;
  if (recording.channelId) io.to(`channel:${recording.channelId}`).emit(event, recording);
  if (!recording.channelId) {
    io.to(`workspace:${recording.workspaceId}`).emit(event, recording);
  } else if (recording.channel?.type === 'PUBLIC') {
    emitToPublicChannel(io, { id: recording.channelId, workspaceId: recording.workspaceId }, event, recording).catch((err) =>
      console.error('recording broadcast failed', err),
    );
  }
}

/** Loads a recording and announces it (after its stored files moved, so open players follow it). */
export async function announceRecording(io: any, event: string, recordingId: string) {
  const recording = await prisma.recording.findUnique({ where: { id: recordingId }, include: RECORDING_INCLUDE });
  if (recording && !recording.isDeleted) broadcastRecording(io, event, recording);
}
