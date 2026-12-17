import { z } from 'zod';
import { prisma } from '@orbit/db';
import { VOICE_MESSAGE_LIMITS, type VoiceMessageMeta } from '@orbit/types';
import { normalizeMimeType } from './fileResponse.js';

/** Where stored files are served from. A file's URL is always this prefix plus its storage key. */
export const INTERNAL_FILE_PREFIX = '/api/files/download/';

/**
 * The voice-message part of an attachment a client sends. Shape only: that the file really is audio, the caller's own
 * and small enough is checked against the stored record in prepareAttachments.
 */
export const voiceMetaSchema = z.object({
  // A little over the recorder's cap, which stops at it: the timer can tick just past the limit before the recorder stops.
  durationMs: z.number().int().min(1).max(VOICE_MESSAGE_LIMITS.maxDurationMs + 2000),
  waveform: z.array(z.number().int().min(0).max(100)).min(1).max(VOICE_MESSAGE_LIMITS.waveformBars),
});

/** One attachment in a request to send a message or a thread reply. Shared by both routes so they cannot drift apart. */
export const attachmentInputSchema = z.object({
  id: z.string().optional(),
  fileUrl: z.string(),
  fileName: z.string(),
  fileType: z.string(),
  fileSize: z.number(),
  fileKey: z.string().optional(),
  storageProvider: z.string().optional(),
  voice: voiceMetaSchema.optional(),
});

export interface AttachmentInput {
  id?: string;
  fileUrl: string;
  fileName?: string;
  fileType?: string;
  fileSize?: number;
  fileKey?: string;
  storageProvider?: string;
  voice?: VoiceMessageMeta;
}

/** Attachment columns that mark a file as a voice message. */
type VoiceColumns = { isVoiceMessage: true; durationMs: number; waveform: number[] };
const voiceColumns = (voice: VoiceMessageMeta): VoiceColumns => ({
  isVoiceMessage: true,
  durationMs: voice.durationMs,
  waveform: voice.waveform,
});

export type PreparedAttachment =
  /** An upload the caller made earlier and has not attached to a message yet: link it. */
  | { kind: 'link'; id: string; voice?: VoiceMessageMeta }
  /** A new record for a file the caller uploaded (a copy, e.g. the same file sent twice) or an external link. */
  | {
      kind: 'create';
      data: { fileName: string; fileKey: string; fileUrl: string; fileType: string; fileSize: number; storageProvider: string } & Partial<VoiceColumns>;
    };

export type PrepareResult = { ok: true; items: PreparedAttachment[] } | { ok: false; error: string };

/**
 * Checks attachments a client wants on a new message BEFORE the message is created. A file stored by Orbit can only be
 * attached by the person who uploaded it (to this workspace): knowing another file's id or storage path is not enough,
 * so a leaked link can never be turned into access, ownership or the right to delete someone else's file. Anything else
 * must be an external http(s) link, which is just a link.
 */
export async function prepareAttachments(userId: string, workspaceId: string, inputs: AttachmentInput[] | undefined): Promise<PrepareResult> {
  const items: PreparedAttachment[] = [];

  if ((inputs ?? []).filter((a) => a.voice).length > 1) {
    return { ok: false, error: 'A message can hold only one voice message' };
  }

  for (const att of inputs ?? []) {
    if (att.id) {
      // Attach an existing record: it must be this user's own upload in this workspace.
      const own = await prisma.attachment.findFirst({
        where: { id: att.id, uploaderId: userId, workspaceId, isDeleted: false },
        select: { id: true, fileType: true, fileSize: true },
      });
      if (!own) return { ok: false, error: 'You can only attach files you uploaded' };
      if (att.voice) {
        const problem = voiceProblem(own.fileType, own.fileSize);
        if (problem) return { ok: false, error: problem };
      }
      items.push({ kind: 'link', id: own.id, ...(att.voice ? { voice: att.voice } : {}) });
      continue;
    }

    const fileName = att.fileName || 'attachment';
    const fileType = att.fileType || 'application/octet-stream';
    const fileSize = att.fileSize || 0;
    const storageProvider = att.storageProvider || 'LOCAL';

    const looksInternal = !!att.fileKey || att.fileUrl.startsWith('/');
    if (looksInternal) {
      const fileKey = att.fileKey ?? '';
      if (!fileKey || att.fileUrl !== INTERNAL_FILE_PREFIX + fileKey) {
        return { ok: false, error: 'Invalid file attachment' };
      }
      // The caller must have uploaded this exact file to this workspace. Prefer an upload not yet attached anywhere.
      const owned = await prisma.attachment.findMany({
        where: { fileKey, uploaderId: userId, workspaceId, isDeleted: false },
        orderBy: { createdAt: 'desc' },
        select: { id: true, messageId: true, fileType: true, fileSize: true },
      });
      if (owned.length === 0) return { ok: false, error: 'You can only attach files you uploaded' };
      if (att.voice) {
        // Judged by the stored record, not by what the client says about the file.
        const problem = voiceProblem(owned[0].fileType, owned[0].fileSize);
        if (problem) return { ok: false, error: problem };
      }
      const unattached = owned.find((o) => o.messageId === null);
      items.push(
        unattached
          ? { kind: 'link', id: unattached.id, ...(att.voice ? { voice: att.voice } : {}) }
          : { kind: 'create', data: { fileName, fileKey, fileUrl: att.fileUrl, fileType, fileSize, storageProvider, ...(att.voice ? voiceColumns(att.voice) : {}) } },
      );
      continue;
    }

    // An external link is just a link: there is no file of ours to call a voice message.
    if (att.voice) return { ok: false, error: 'A voice message must be a recording uploaded to Orbit' };
    if (!/^https?:\/\//i.test(att.fileUrl)) return { ok: false, error: 'Invalid file attachment' };
    items.push({ kind: 'create', data: { fileName, fileKey: att.fileUrl, fileUrl: att.fileUrl, fileType, fileSize, storageProvider } });
  }

  return { ok: true, items };
}

/** Why a stored file can't be a voice message, or null when it can. */
function voiceProblem(fileType: string, fileSize: number): string | null {
  if (!normalizeMimeType(fileType).startsWith('audio/')) return 'A voice message must be an audio recording';
  if (fileSize <= 0 || fileSize > VOICE_MESSAGE_LIMITS.maxBytes) {
    return `A voice message can be at most ${VOICE_MESSAGE_LIMITS.maxBytes / (1024 * 1024)} MB`;
  }
  return null;
}

/** Applies prepared attachments to a message that has just been created. */
export async function applyAttachments(items: PreparedAttachment[], target: { messageId: string; channelId: string; workspaceId: string; uploaderId: string }) {
  for (const item of items) {
    if (item.kind === 'link') {
      await prisma.attachment.update({
        where: { id: item.id },
        data: { messageId: target.messageId, channelId: target.channelId, ...(item.voice ? voiceColumns(item.voice) : {}) },
      });
    } else {
      await prisma.attachment.create({
        data: {
          workspaceId: target.workspaceId,
          channelId: target.channelId,
          messageId: target.messageId,
          uploaderId: target.uploaderId,
          ...item.data,
        },
      });
    }
  }
}
