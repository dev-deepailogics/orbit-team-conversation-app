import { classifyFileType } from './storage.js';
import { toPlainText } from './plainText.js';

export interface NotifyFile {
  fileName: string;
  fileType: string;
  isVoiceMessage?: boolean | null;
}

const NOUNS = { images: ['an image', 'images'], videos: ['a video', 'videos'], audio: ['an audio file', 'audio files'] } as const;

/** What a message with files and no text says in a notification: "Sent an image", "Sent 3 videos", "Sent a file". */
export function describeFiles(files: readonly NotifyFile[]): string | null {
  if (files.length === 0) return null;
  if (files.some((f) => f.isVoiceMessage)) return 'Sent a voice message';
  const kinds = new Set(files.map((f) => classifyFileType(f.fileType, f.fileName)));
  const [only] = kinds.size === 1 ? kinds : [];
  const noun = only && only in NOUNS ? NOUNS[only as keyof typeof NOUNS] : (['a file', 'files'] as const);
  return files.length === 1 ? `Sent ${noun[0]}` : `Sent ${files.length} ${noun[1]}`;
}

/** The plain-text line a notification shows: the message's text, else what it carries, else a generic line. */
export function notifyBody(content: string | null | undefined, files: readonly NotifyFile[], maxLength = 160): string {
  return toPlainText(content ?? '', maxLength) || describeFiles(files) || 'New message';
}
