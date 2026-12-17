import React from 'react';
import { Loader2, Mic, Paperclip, RotateCcw, Trash2, AlertTriangle } from '@/components/ui/icons';
import type { PendingMessage } from '../../stores/chatStore';
import { discardMessage, retryMessage, useUploadProgress } from '../../lib/outbox';
import { Avatar } from '../project/projectViewUtils';
import { DANGER } from '../channel/modalKit';
import { AnonAvatar } from './AnonAvatar';
import { MarkdownRenderer, type MentionMember } from './MarkdownRenderer';
import { formatDuration } from '../../lib/voice';

interface PendingMessageRowProps {
  pending: PendingMessage;
  /** How the sender appears: their own name and picture, or their persona in an anonymous channel. */
  author: { name: string; avatarUrl?: string | null; anonEmoji?: string };
  avatarSize?: number;
  mentionMembers?: MentionMember[];
  currentUsername?: string;
}

const actionClass =
  'inline-flex items-center gap-1 text-xs font-semibold rounded px-1 -mx-1 transition hover:bg-[var(--theme-fill-hover)]';

/** A message this user sent that the server hasn't confirmed: "Sending…", or "Not sent" with retry and discard. */
export const PendingMessageRow: React.FC<PendingMessageRowProps> = ({
  pending,
  author,
  avatarSize = 36,
  mentionMembers,
  currentUsername,
}) => {
  const failed = pending.status === 'failed';
  const progress = useUploadProgress((s) => s.byClient[pending.clientId]);
  // Overall percentage of the files still going up (by size), shown next to "Sending…"
  let overall: number | null = null;
  if (progress && !failed) {
    let total = 0;
    let done = 0;
    pending.attachments.forEach((a, i) => {
      const size = Math.max(a.fileSize || 0, 1);
      total += size;
      done += size * ((progress[i] ?? (a.fileKey ? 100 : 0)) / 100);
    });
    overall = total ? Math.min(100, Math.round((done / total) * 100)) : null;
  }
  return (
    <div
      className="flex gap-3 py-1"
      data-pending-message={pending.clientId}
      aria-live="polite"
      style={{ opacity: failed ? 1 : 0.65 }}
    >
      {author.anonEmoji ? (
        <AnonAvatar name={author.name} emoji={author.anonEmoji} size={avatarSize} />
      ) : (
        <Avatar name={author.name} src={author.avatarUrl} size={avatarSize} className="shrink-0 self-start" />
      )}
      <div className="flex-1 min-w-0 flex flex-col gap-[3px]">
        <div className="flex items-center gap-2 leading-none">
          <span className="font-bold text-sm" style={{ color: 'var(--theme-text)' }}>
            You
          </span>
          {failed ? (
            <span className="text-xs flex items-center gap-1" style={{ color: DANGER }}>
              <AlertTriangle size={12} />
              Not sent{pending.error ? ` · ${pending.error}` : ''}
            </span>
          ) : (
            <span className="text-xs flex items-center gap-1" style={{ color: 'var(--theme-text-muted)' }}>
              <Loader2 size={12} className="animate-spin" />
              Sending…{overall !== null && ` ${overall}%`}
            </span>
          )}
        </div>

        {pending.quotedMessage && (
          <div
            className="text-xs truncate border-l-2 pl-2"
            style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}
          >
            {pending.quotedMessage.content}
          </div>
        )}

        {pending.content && (
          <div className="text-sm leading-[21px] max-w-none break-words" style={{ color: 'var(--theme-text)' }}>
            <MarkdownRenderer content={pending.content} mentionMembers={mentionMembers} currentUsername={currentUsername} />
          </div>
        )}

        {pending.attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {pending.attachments.map((a, i) => {
              const percent = !failed && progress ? progress[i] : undefined;
              return (
                <span
                  key={a.id || a.fileUrl}
                  className="relative overflow-hidden h-7 max-w-[260px] px-2 rounded-md border flex items-center gap-1.5 text-xs"
                  style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text)' }}
                >
                  {a.isVoiceMessage ? <Mic size={12} className="shrink-0" /> : <Paperclip size={12} className="shrink-0" />}
                  <span className="truncate">{a.isVoiceMessage ? `Voice message · ${formatDuration(a.durationMs ?? 0)}` : a.fileName}</span>
                  {percent !== undefined && percent < 100 && (
                    <span className="tabular-nums shrink-0 font-semibold" style={{ color: 'var(--theme-primary)' }}>
                      {percent}%
                    </span>
                  )}
                  {percent !== undefined && (
                    <span
                      className="absolute left-0 bottom-0 h-[2px] transition-[width] duration-200"
                      style={{ width: `${percent}%`, background: 'var(--theme-primary)' }}
                    />
                  )}
                </span>
              );
            })}
          </div>
        )}

        {failed && (
          <div className="flex items-center gap-3 pt-0.5">
            <button type="button" onClick={() => retryMessage(pending.clientId)} className={actionClass} style={{ color: 'var(--theme-primary)' }}>
              <RotateCcw size={12} />
              Retry
            </button>
            <button
              type="button"
              onClick={() => discardMessage(pending.clientId)}
              className={actionClass}
              style={{ color: 'var(--theme-text-muted)' }}
            >
              <Trash2 size={12} />
              Discard
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
