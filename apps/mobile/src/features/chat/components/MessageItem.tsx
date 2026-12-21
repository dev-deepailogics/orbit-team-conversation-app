import { memo } from 'react';
import { Image, Platform, Pressable, View } from 'react-native';
import { ChevronRight, Download, Forward, Play } from '@/components/icons';
import type { Message } from '@orbit/types';
import { Avatar } from '@/components/Avatar';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import {
  fileUrl,
  formatBytes,
  formatDay,
  formatTime,
  groupReactions,
  extension,
  fileIcon,
  isMedia,
  isVideo,
  previewKind,
  deletedLabel,
  isForward,
  isNewDay,
  messageChangeLabel,
  senderAvatarUrl,
  senderEmoji,
  senderName,
  showHeader,
} from '../utils';
import { downloadFile } from '../download';
import { openFilePreview, openGallery } from '../filePreview';
import { PDF_THUMBNAIL_MAX_BYTES, PdfThumbnail } from './PdfThumbnail';
import { MarkdownText } from './MarkdownText';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';
import { playableOn } from '../voice';
import { mentionDirectoryOf } from '../mentions';
import { useAuthStore } from '@/features/auth/store';
import { useWorkspaceStore } from '@/features/workspaces/store';

interface Props {
  message: Message;
  prev: Message | undefined;
  myId: string | undefined;
  onLongPress: (m: Message) => void;
  onToggleReaction: (m: Message, emoji: string) => void;
  // Omitted inside a thread, where replies don't have their own threads.
  onOpenThread?: (m: Message) => void;
  // Tinted briefly after jumping to it (search result).
  highlighted?: boolean;
}

export const MessageItem = memo(function MessageItemView({
  message: m,
  prev,
  myId,
  onLongPress,
  onToggleReaction,
  onOpenThread,
  highlighted,
}: Props) {
  const { colors } = useTheme();
  const header = showHeader(prev, m);
  const reactions = groupReactions(m.reactions, myId);
  const name = senderName(m);
  const attachments = (m.attachments ?? []).filter(a => !a.isDeleted);
  // A voice message is always shown by the voice player, whatever its file is.
  const voices = attachments.filter(a => a.isVoiceMessage);
  const media = attachments.filter(a => !a.isVoiceMessage && isMedia(a.fileType));
  const files = attachments.filter(a => !a.isVoiceMessage && !isMedia(a.fileType));
  const changeLabel = messageChangeLabel(m);
  // Cached per members array (mentionDirectoryOf), so this selector returns the same array until members change.
  const mentionMembers = useWorkspaceStore(s =>
    mentionDirectoryOf(s.current?.channels.find(c => c.id === m.channelId), s.current?.members),
  );
  const myUsername = useAuthStore(s => s.user?.username);

  return (
    <View>
      {isNewDay(prev, m) && (
        // Slack's day divider: a pill sitting on a hairline.
        <View className="my-3 justify-center">
          <View className="absolute left-0 right-0 h-px bg-border" />
          <View className="self-center rounded-full border border-border bg-background px-3 py-1">
            <Text className="text-xs font-bold">{formatDay(m.createdAt)}</Text>
          </View>
        </View>
      )}
      <Pressable
        onLongPress={m.isDeleted ? undefined : () => onLongPress(m)}
        delayLongPress={300}
        className={cn('flex-row gap-2 px-4 pb-1 active:bg-muted', header ? 'pt-2.5' : 'pt-0', highlighted && 'bg-warning/20')}
      >
        <View className="w-9">{header && <Avatar name={name} url={senderAvatarUrl(m)} emoji={senderEmoji(m)} />}</View>
        <View className="flex-1">
          {header && (
            <View className="flex-row items-baseline gap-2">
              <Text className="shrink font-bold" numberOfLines={1}>
                {name}
              </Text>
              {!!m.bot && <Text className="rounded bg-muted px-1 text-2xs font-bold text-muted-foreground">APP</Text>}
              <Text className="text-xs text-muted-foreground">{formatTime(m.createdAt)}</Text>
            </View>
          )}

          {!m.isDeleted && isForward(m) && (
            <View className="flex-row items-center gap-1">
              <Forward size={12} color={colors.mutedForeground} />
              <Text className="shrink text-xs text-muted-foreground" numberOfLines={1}>
                Forwarded from {senderName(m.quotedMessage!)}
                {m.quotedMessage!.channel && !['DIRECT', 'GROUP_DIRECT'].includes(m.quotedMessage!.channel.type)
                  ? ` in #${m.quotedMessage!.channel.name}`
                  : ''}
              </Text>
            </View>
          )}

          {m.isDeleted ? (
            <View>
              <Text className="italic text-muted-foreground">{deletedLabel(m)}</Text>
              {!!changeLabel && <Text className="text-xs text-subtle">({changeLabel})</Text>}
            </View>
          ) : (
            !!m.content && (
              <View>
                <MarkdownText content={m.content} mentionMembers={mentionMembers} me={myUsername} />
                {m.isEdited && <Text className="text-xs text-subtle">({changeLabel ?? 'edited'})</Text>}
              </View>
            )
          )}

          {!m.isDeleted &&
            voices.map(v => (
              <View key={v.id} className="mt-1.5 max-w-[340px] rounded-xl border border-border py-1.5 pl-2 pr-1">
                <VoiceMessagePlayer
                  uri={fileUrl(v)}
                  authed
                  durationMs={v.durationMs ?? 0}
                  waveform={v.waveform}
                  playable={playableOn(Platform.OS, v.fileType, v.fileName)}
                  trailing={
                    <Pressable
                      onPress={() => downloadFile(v)}
                      hitSlop={8}
                      className="h-9 w-9 items-center justify-center rounded-full active:bg-muted"
                      accessibilityRole="button"
                      accessibilityLabel="Download voice message"
                    >
                      <Download size={17} color={colors.mutedForeground} />
                    </Pressable>
                  }
                />
              </View>
            ))}

          {!m.isDeleted && media.length > 0 && (
            <View className="mt-1.5 flex-row flex-wrap gap-1.5">
              {media.map((a, i) => {
                const size = media.length === 1 ? 'h-48 w-64' : 'h-28 w-28';
                return (
                  <Pressable
                    key={a.id}
                    onPress={() => openGallery({ images: media, index: i })}
                    className="overflow-hidden rounded-lg border border-border bg-muted"
                    accessibilityRole="imagebutton"
                    accessibilityLabel={`${isVideo(a.fileType) ? 'Play' : 'Open'} ${a.fileName}`}
                  >
                    {isVideo(a.fileType) ? (
                      // ponytail: no thumbnail (needs one generated at upload); a play tile like a missing Slack preview.
                      <View className={cn(size, 'items-center justify-center bg-overlay')}>
                        <View className="h-12 w-12 items-center justify-center rounded-full border-2 border-overlay-foreground">
                          <Play size={22} color={colors.overlayForeground} fill={colors.overlayForeground} />
                        </View>
                        <Text
                          className="absolute bottom-1.5 left-2 right-2 text-xs text-overlay-foreground"
                          numberOfLines={1}
                        >
                          {a.fileName}
                        </Text>
                      </View>
                    ) : (
                      <Image source={{ uri: fileUrl(a) }} className={size} resizeMode="cover" />
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}

          {/* Other files: a card (Slack's) that opens the file preview, with its own download button. */}
          {!m.isDeleted &&
            files.map(f => {
              const Icon = fileIcon(f.fileType);
              return (
                <Pressable
                  key={f.id}
                  onPress={() => openFilePreview(f)}
                  className="mt-1.5 overflow-hidden rounded-xl border border-border active:bg-muted"
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${f.fileName}`}
                >
                  {previewKind(f.fileType, f.fileName) === 'pdf' && f.fileSize <= PDF_THUMBNAIL_MAX_BYTES && (
                    <PdfThumbnail file={f} />
                  )}
                  <View className="flex-row items-center gap-3 p-2.5">
                    <View className="h-10 w-10 items-center justify-center rounded-lg bg-muted">
                      <Icon size={20} color={colors.destructive} />
                    </View>
                    <View className="flex-1">
                      <Text className="text-sm font-bold" numberOfLines={1}>
                        {f.fileName}
                      </Text>
                      <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                        {[extension(f.fileName), formatBytes(f.fileSize)].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => downloadFile(f)}
                      hitSlop={8}
                      className="h-10 w-10 items-center justify-center rounded-full active:bg-border"
                      accessibilityRole="button"
                      accessibilityLabel={`Download ${f.fileName}`}
                    >
                      <Download size={18} color={colors.mutedForeground} />
                    </Pressable>
                  </View>
                </Pressable>
              );
            })}

          {reactions.length > 0 && (
            <View className="mt-1 flex-row flex-wrap gap-1.5">
              {reactions.map(r => (
                <Pressable
                  key={r.emoji}
                  onPress={() => onToggleReaction(m, r.emoji)}
                  hitSlop={4}
                  className={cn(
                    'h-7 flex-row items-center gap-1 rounded-full border px-2',
                    r.mine ? 'border-link bg-accent' : 'border-transparent bg-muted',
                  )}
                  accessibilityLabel={`${r.emoji} ${r.count}${r.mine ? ', you reacted' : ''}`}
                >
                  <Text className="text-sm">{r.emoji}</Text>
                  <Text className={cn('text-xs font-bold', r.mine ? 'text-accent-foreground' : 'text-muted-foreground')}>{r.count}</Text>
                </Pressable>
              ))}
            </View>
          )}

          {onOpenThread && !!m.replyCount && (
            <Pressable onPress={() => onOpenThread(m)} hitSlop={8} className="mt-1 flex-row items-center gap-0.5 self-start">
              <Text className="text-sm font-bold text-link">
                {m.replyCount === 1 ? '1 reply' : `${m.replyCount} replies`}
              </Text>
              <ChevronRight size={14} color={colors.link} strokeWidth={2.5} />
            </Pressable>
          )}
        </View>
      </Pressable>
    </View>
  );
});
