import { memo } from 'react';
import { Image, Pressable, View } from 'react-native';
import type { Attachment } from '@orbit/types';
import { Text } from '@/components/ui/text';
import { openFilePreview } from '@/features/chat/filePreview';
import { extension, fileIcon, fileUrl, formatBytes, isImage } from '@/features/chat/utils';
import { useTheme } from '@/lib/theme';
import { resultDate } from '../utils';
import { Highlight } from './Highlight';

interface Props {
  file: Attachment;
  where: string;
  createdAt: string;
  term: string;
}

// One file hit. Tapping opens the file preview (same as in chat).
export const FileResult = memo(function FileResultView({ file, where, createdAt, term }: Props) {
  const { colors } = useTheme();
  const Icon = fileIcon(file.fileType);
  const ext = extension(file.fileName);

  return (
    <Pressable
      onPress={() => openFilePreview(file)}
      className="min-h-[64px] flex-row items-center gap-4 px-4 py-2.5 active:bg-muted"
      accessibilityRole="link"
      accessibilityLabel={`Open ${file.fileName}`}
    >
      {isImage(file.fileType) ? (
        <Image source={{ uri: fileUrl(file) }} className="h-10 w-10 rounded-lg bg-muted" resizeMode="cover" />
      ) : (
        <View className="h-10 w-10 items-center justify-center rounded-lg bg-muted">
          <Icon size={20} color={colors.destructive} />
        </View>
      )}
      <View className="flex-1">
        <Text className="text-lg" numberOfLines={1}>
          <Highlight text={file.fileName} term={term} className="text-lg" />
          {!!ext && <Text className="text-lg text-muted-foreground"> · {ext}</Text>}
        </Text>
        <Text className="text-sm text-muted-foreground" numberOfLines={1}>
          {where} · {resultDate(createdAt)} · {formatBytes(file.fileSize)}
        </Text>
      </View>
    </Pressable>
  );
});
