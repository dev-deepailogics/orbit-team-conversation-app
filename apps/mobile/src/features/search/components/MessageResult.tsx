import { memo } from 'react';
import { Image, Pressable, View } from 'react-native';
import { Hash, Lock, Paperclip, VenetianMask } from '@/components/icons';
import { Avatar } from '@/components/Avatar';
import { Text } from '@/components/ui/text';
import { fileUrl, formatTime, isImage, senderAvatarUrl, senderEmoji, senderName } from '@/features/chat/utils';
import { useTheme } from '@/lib/theme';
import type { SearchMessage } from '../types';
import { plainText, resultDate, snippet } from '../utils';
import { Highlight } from './Highlight';

interface Props {
  message: SearchMessage;
  // Where it was posted: "#general" style name, or the other people for a DM.
  where: string;
  isDm: boolean;
  term: string;
  onPress: (m: SearchMessage) => void;
}

// One message hit: "🔒 channel - Nov 26th   7:39 AM", then sender, highlighted text and the first image.
export const MessageResult = memo(function MessageResultView({ message: m, where, isDm, term, onPress }: Props) {
  const { colors } = useTheme();
  const name = senderName(m);
  const attachments = (m.attachments ?? []).filter(a => !a.isDeleted);
  const image = attachments.find(a => isImage(a.fileType));
  const files = attachments.filter(a => !isImage(a.fileType));
  const text = snippet(plainText(m.content ?? ''), term);
  const Icon = m.channel?.isAnonymous ? VenetianMask : m.channel?.type === 'PRIVATE' ? Lock : Hash;

  return (
    <Pressable
      onPress={() => onPress(m)}
      className="gap-2 border-b border-border px-4 py-3.5 active:bg-muted"
      accessibilityRole="button"
      accessibilityLabel={`${name} in ${where}: ${text}`}
    >
      <View className="flex-row items-center gap-3">
        <View className="flex-1 flex-row items-center gap-1">
          {!isDm && <Icon size={15} color={colors.mutedForeground} strokeWidth={2.25} />}
          <Text className="shrink text-muted-foreground" numberOfLines={1}>
            <Text className="font-bold text-muted-foreground">{where}</Text> - {resultDate(m.createdAt)}
          </Text>
        </View>
        <Text className="text-sm text-muted-foreground">{formatTime(m.createdAt)}</Text>
      </View>

      <View className="flex-row gap-3">
        <Avatar name={name} url={senderAvatarUrl(m)} emoji={senderEmoji(m)} className="h-10 w-10" />
        <View className="flex-1 gap-0.5">
          <View className="flex-row items-center gap-2">
            <Text className="shrink text-lg font-bold" numberOfLines={1}>
              {name}
            </Text>
            {!!m.bot && <Text className="rounded bg-muted px-1 text-2xs font-bold text-muted-foreground">APP</Text>}
          </View>
          {!!m.parentMessageId && <Text className="text-xs text-muted-foreground">Replied in a thread</Text>}
          {!!text && <Highlight text={text} term={term} mode="mark" className="text-lg" numberOfLines={4} />}
          {!!image && (
            <Image
              source={{ uri: fileUrl(image) }}
              className="mt-1.5 h-44 w-full rounded-xl border border-border bg-muted"
              resizeMode="cover"
              accessibilityLabel={image.fileName}
            />
          )}
          {files.slice(0, 2).map(f => (
            <View key={f.id} className="mt-1.5 flex-row items-center gap-2 self-start rounded-lg border border-border px-3 py-2">
              <Paperclip size={14} color={colors.mutedForeground} />
              <Highlight text={f.fileName} term={term} mode="mark" className="shrink text-sm font-bold" numberOfLines={1} />
            </View>
          ))}
        </View>
      </View>
    </Pressable>
  );
});
