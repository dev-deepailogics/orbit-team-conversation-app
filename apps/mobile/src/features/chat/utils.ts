import type { Attachment, Message, Reaction } from '@orbit/types';
import {
  File,
  FileHeadphone,
  FilePlay,
  FileSpreadsheet,
  FileText,
  Presentation,
  type LucideIcon,
} from '@/components/icons';
import { SERVER_URL } from '@/lib/config';

// Socket payloads for normal channels don't carry isSelf, so fall back to comparing ids.
export const isMine = (m: Message, myId: string | undefined) => !!m.isSelf || (!!myId && m.userId === myId);

// A forward quotes a message from another channel; it's a read-only copy.
export const isForward = (m: Message) => !!m.quotedMessage && m.quotedMessage.channelId !== m.channelId;

// Mirrors apps/server/src/routes/messages.ts: only authors edit (never forwards); authors and workspace admins delete.
export function messagePermissions(m: Message, myId: string | undefined, isAdmin: boolean) {
  const mine = !m.bot && !m.isDeleted && isMine(m, myId);
  return { canEdit: mine && !isForward(m), canDelete: !m.isDeleted && (mine || isAdmin) };
}

export function senderName(m: Message): string {
  if (m.isAnonymous && !m.bot) return m.anonName || m.user?.displayName || 'Anonymous Member';
  return m.bot?.name || m.user?.displayName || m.user?.username || 'Unknown';
}

// Never for anonymous posts: the real user's photo would unmask them.
export function senderAvatarUrl(m: Message): string | null | undefined {
  if (m.bot) return m.bot.avatarUrl;
  return m.isAnonymous ? null : m.user?.avatarUrl;
}

export function senderEmoji(m: Message): string | null {
  if (m.bot) return '🤖';
  return m.isAnonymous ? m.anonEmoji || '🎭' : null;
}

const GROUP_GAP_MS = 5 * 60 * 1000;

export function isNewDay(prev: Message | undefined, m: Message): boolean {
  return !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
}

// Slack groups consecutive messages from the same sender within a few minutes under one name/avatar.
export function showHeader(prev: Message | undefined, m: Message): boolean {
  if (!prev || isNewDay(prev, m)) return true;
  const sender = (x: Message) => x.bot?.id ?? (x.isAnonymous ? x.anonName : x.userId);
  return sender(prev) !== sender(m) || Date.parse(m.createdAt) - Date.parse(prev.createdAt) > GROUP_GAP_MS;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// "edited 10:45 AM" / "deleted 10:45 AM" for an edited or deleted message whose updatedAt differs from its createdAt,
// with a short date added when that happened on another day than it was sent. Null otherwise (never changed, or only
// touched some other way, e.g. pinned).
export function messageChangeLabel(m: Pick<Message, 'createdAt' | 'updatedAt' | 'isEdited' | 'isDeleted'>): string | null {
  if (!m.isEdited && !m.isDeleted) return null;
  const created = new Date(m.createdAt);
  const updated = new Date(m.updatedAt);
  if (!m.updatedAt || isNaN(created.getTime()) || isNaN(updated.getTime()) || created.getTime() === updated.getTime()) {
    return null;
  }
  const time = formatTime(m.updatedAt);
  const when =
    created.toDateString() === updated.toDateString()
      ? time
      : `${updated.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
  return `${m.isDeleted ? 'deleted' : 'edited'} ${when}`;
}

// The placeholder for a deleted message; names the admin when someone other than the author deleted it.
export function deletedLabel(m: Pick<Message, 'deletedByName'>): string {
  return m.deletedByName ? `This message was deleted by ${m.deletedByName}.` : 'This message was deleted.';
}

export function formatDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export interface ReactionGroup {
  emoji: string;
  count: number;
  mine: boolean;
}

export function groupReactions(reactions: Reaction[] | undefined, myId: string | undefined): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const r of reactions ?? []) {
    const g = groups.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
    g.count += 1;
    g.mine ||= r.userId === myId;
    groups.set(r.emoji, g);
  }
  return [...groups.values()];
}

export function typingLabel(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return 'Several people are typing…';
}

// SVGs can't be drawn by <Image>, so they're treated as plain files.
export const isImage = (type: string) => type.startsWith('image/') && !type.includes('svg');
export const isVideo = (type: string) => type.startsWith('video/');
// Shown in the full-screen viewer (ImageViewer) instead of as a file row.
export const isMedia = (type: string) => isImage(type) || isVideo(type);

// "PDF", "DOCX"… from the file name (Slack: "design.pdf · PDF").
export const extension = (name: string) => (name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 5) : '');

export function fileIcon(type: string): LucideIcon {
  if (type.startsWith('audio/')) return FileHeadphone;
  if (type.startsWith('video/')) return FilePlay;
  if (/sheet|excel|csv/.test(type)) return FileSpreadsheet;
  if (/presentation|powerpoint/.test(type)) return Presentation;
  if (/pdf|word|text|rtf/.test(type)) return FileText;
  return File;
}

export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'document' | 'other';

// Plain text is shown as-is up to this size; bigger files get the download card (one <Text> that large is slow).
export const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

const TEXT_EXT = /^(TXT|MD|CSV|TSV|LOG|JSON|XML|YML|YAML|INI|TOML|JS|TS|TSX|JSX|PY|RB|GO|JAVA|KT|SWIFT|C|H|CPP|CS|PHP|SH|SQL|CSS|HTML)$/;
// Office / iWork / RTF: what iOS's previewer (Quick Look) renders. Android has no built-in viewer for these.
const DOCUMENT_TYPE = /msword|wordprocessing|ms-excel|spreadsheetml|ms-powerpoint|presentationml|rtf|iwork|vnd\.apple\.(pages|numbers|keynote)/;
const DOCUMENT_EXT = /^(DOC|DOCX|XLS|XLSX|PPT|PPTX|RTF|PAGES|NUMBE|KEY)$/;

/** How the file preview shows an attachment (MIME type first, the file name's extension when the type is generic). */
export function previewKind(type: string, name: string): PreviewKind {
  const ext = extension(name);
  if (isImage(type)) return 'image';
  if (isVideo(type)) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type === 'application/pdf' || ext === 'PDF') return 'pdf';
  if (DOCUMENT_TYPE.test(type) || DOCUMENT_EXT.test(ext)) return 'document';
  if (type.startsWith('text/') || /json|xml|javascript|yaml/.test(type) || TEXT_EXT.test(ext)) return 'text';
  return 'other';
}

// Needs auth (Bearer or the file-session cookie, see apps/server/src/services/fileAccess.ts).
export const fileUrl = (a: Pick<Attachment, 'fileUrl'>) => SERVER_URL + a.fileUrl;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// 'IMG_1.HEIC' + 'jpg' → 'IMG_1.jpg' (compression and editing change the format, so the name has to follow).
export const withExtension = (name: string, ext: string) => `${name.replace(/\.[^./]*$/, '') || 'file'}.${ext}`;
