'use client';

import React, { useRef, useState } from 'react';
import type { Attachment } from '@orbit/types';
import { AtSign, Loader2, Paperclip, Smile, X } from '@/components/ui/icons';
import { compressFile, shouldCompress } from '../../lib/compression';
import { partitionUploadable, releaseLocalFile, stageLocalFile, uploadErrorMessage, type StagedLocalFile } from '../../lib/fileUpload';
import type { MessageEdit } from '../../lib/messageEdit';
import { CompressFileConfirmModal } from './CompressFileConfirmModal';
import { formatFileSize } from './FileAttachmentList';
import { EmojiPickerPopover } from './EmojiPickerPopover';
import { RichTextEditor, RichTextEditorRef, type MentionUser } from './RichTextEditor';

interface MessageEditBoxProps {
  /** The message's markdown. */
  initialValue: string;
  /** The files it already has; each can be taken off. */
  attachments?: Attachment[];
  workspaceId: string;
  channelId: string;
  uploaderId?: string;
  mentionUsers?: MentionUser[];
  isSaving: boolean;
  placeholder?: string;
  onSave: (edit: MessageEdit) => void;
  onCancel: () => void;
}

/**
 * Edits a message in the same rich editor as the composer (formatting toolbar, @mentions, emoji), like Slack:
 * Enter saves, Shift+Enter adds a line, Escape cancels.
 * Files can be added (uploaded when saved) and the existing ones taken off.
 */
export const MessageEditBox: React.FC<MessageEditBoxProps> = ({
  initialValue,
  attachments = [],
  workspaceId,
  channelId,
  uploaderId,
  mentionUsers = [],
  isSaving,
  placeholder = 'Edit message...',
  onSave,
  onCancel,
}) => {
  const editorRef = useRef<RichTextEditorRef>(null);
  const [isEmpty, setIsEmpty] = useState(!initialValue.trim());
  const [showEmoji, setShowEmoji] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState<StagedLocalFile[]>([]);
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const keptFiles = attachments.filter((a) => !removedIds.includes(a.id));
  const hasFiles = keptFiles.length + added.length > 0;

  // Same flow as the composer: files that can be compressed ask first, the rest are staged straight away.
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [isCompressing, setIsCompressing] = useState(false);

  const stage = async (files: File[], compress: boolean) => {
    if (compress) setIsCompressing(true);
    try {
      const staged: StagedLocalFile[] = [];
      for (let file of files) {
        if (compress && shouldCompress(file)) {
          try {
            file = await compressFile(file);
          } catch (err) {
            console.error('Compression failed for file', file.name, err);
          }
        }
        staged.push(stageLocalFile(file, { workspaceId, channelId, uploaderId }));
      }
      setAdded((prev) => [...prev, ...staged]);
    } catch (err) {
      alert(uploadErrorMessage(err));
    } finally {
      setIsCompressing(false);
      setPendingFiles([]);
    }
  };

  const addFiles = (list: FileList | null) => {
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!list?.length) return;
    const { accepted, rejected } = partitionUploadable(Array.from(list));
    if (rejected.length > 0) alert(`These files can't be uploaded:\n\n${rejected.join('\n')}`);
    if (accepted.length === 0) return;
    if (accepted.some(shouldCompress)) setPendingFiles(accepted);
    else void stage(accepted, false);
  };

  const dropAdded = (file: StagedLocalFile) => {
    releaseLocalFile(file);
    setAdded((prev) => prev.filter((f) => f !== file));
  };

  const save = () => {
    const markdown = editorRef.current?.getMarkdown().trim() ?? '';
    // Saving twice (Enter then the button) or saving nothing would otherwise send a request
    if ((!markdown && !hasFiles) || isSaving) return;
    onSave({ content: markdown, added, removedIds });
  };

  const chip = 'flex items-center gap-1.5 max-w-[220px] px-2 py-1 rounded-md border text-xs';

  const iconButton = 'w-7 h-7 rounded-lg flex items-center justify-center transition hover:bg-[var(--theme-fill-hover)]';

  return (
    <div className="mt-2 relative">
      <div
        className="rounded-xl border focus-within:ring-1"
        style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}
      >
        <RichTextEditor
          ref={editorRef}
          initialValue={initialValue}
          placeholder={placeholder}
          autoFocus
          showToolbar
          minHeight="44px"
          mentionUsers={mentionUsers}
          onTyping={(text) => setIsEmpty(!text.trim())}
          onSubmit={save}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        {hasFiles && (
          <div className="flex flex-wrap gap-1.5 px-3 pb-2">
            {keptFiles.map((a) => (
              <span key={a.id} className={chip} style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-primary)' }}>
                <span className="truncate" title={a.fileName}>{a.fileName}</span>
                <button type="button" title="Remove file" aria-label={`Remove ${a.fileName}`} onClick={() => setRemovedIds((p) => [...p, a.id])}>
                  <X size={12} />
                </button>
              </span>
            ))}
            {added.map((f) => (
              <span key={f.fileUrl} className={chip} style={{ borderColor: 'var(--theme-primary)', color: 'var(--theme-text-primary)' }}>
                <span className="truncate" title={f.fileName}>{f.fileName}</span>
                <span style={{ color: 'var(--theme-text-muted)' }}>{formatFileSize(f.fileSize)}</span>
                <button type="button" title="Remove file" aria-label={`Remove ${f.fileName}`} onClick={() => dropAdded(f)} disabled={isSaving}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between gap-2 px-2 pb-2">
          <div className="flex items-center gap-0.5" style={{ color: 'var(--theme-text-muted)' }}>
            <button type="button" title="Add emoji" onClick={() => setShowEmoji((v) => !v)} className={iconButton}>
              <Smile size={16} />
            </button>
            <input type="file" ref={fileInputRef} multiple className="hidden" onChange={(e) => addFiles(e.target.files)} />
            <button type="button" title="Attach files" onClick={() => fileInputRef.current?.click()} disabled={isSaving} className={iconButton}>
              <Paperclip size={16} />
            </button>
            {mentionUsers.length > 0 && (
              <button type="button" title="Mention someone" onClick={() => editorRef.current?.insertEmoji('@')} className={iconButton}>
                <AtSign size={16} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSaving}
              className="px-3 py-1 rounded-md text-xs font-medium border hover:bg-[var(--theme-fill-hover)] transition"
              style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-primary)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={isSaving || (isEmpty && !hasFiles)}
              className="px-3 py-1 rounded-md text-xs font-semibold text-[var(--theme-primary-text)] transition flex items-center gap-1.5 disabled:opacity-50"
              style={{ backgroundColor: 'var(--theme-primary)' }}
            >
              {isSaving ? (
                <>
                  <Loader2 size={12} className="animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                'Save'
              )}
            </button>
          </div>
        </div>
      </div>
      <CompressFileConfirmModal
        isOpen={pendingFiles.length > 0}
        files={pendingFiles}
        isCompressing={isCompressing}
        onConfirmCompress={() => stage(pendingFiles, true)}
        onSkip={() => stage(pendingFiles, false)}
        onCancel={() => setPendingFiles([])}
      />
      <EmojiPickerPopover
        isOpen={showEmoji}
        onClose={() => setShowEmoji(false)}
        onSelectEmoji={(emoji) => editorRef.current?.insertEmoji(emoji)}
        title="Add Emoji"
        positionClass="bottom-full mb-2 left-0 z-50"
      />
    </div>
  );
};
