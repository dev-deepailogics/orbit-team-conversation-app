import { memo } from 'react';
import { Image, Linking, Pressable, View } from 'react-native';
import {
  File,
  FileHeadphone,
  FilePlay,
  FileSpreadsheet,
  FileText,
  Presentation,
  type LucideIcon,
} from '@/components/icons';
import type { Attachment } from '@orbit/types';
import { Text } from '@/components/ui/text';
import { fileUrl, formatBytes, isImage } from '@/features/chat/utils';
import { useTheme } from '@/lib/theme';
import { resultDate } from '../utils';
import { Highlight } from './Highlight';

function fileIcon(type: string): LucideIcon {
  if (type.startsWith('audio/')) return FileHeadphone;
  if (type.startsWith('video/')) return FilePlay;
  if (/sheet|excel|csv/.test(type)) return FileSpreadsheet;
  if (/presentation|powerpoint/.test(type)) return Presentation;
  if (/pdf|word|text|rtf/.test(type)) return FileText;
  return File;
}

// "PDF", "PNG"… from the file name, for the dimmed suffix after it (Slack: "design.pdf · PDF").
const extension = (name: string) => (name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 5) : '');

interface Props {
  file: Attachment;
  where: string;
  createdAt: string;
  term: string;
}

// One file hit. Opens in the browser, which previews PDFs/images/video and downloads the rest (same as in chat).
export const FileResult = memo(function FileResultView({ file, where, createdAt, term }: Props) {
  const { colors } = useTheme();
  const Icon = fileIcon(file.fileType);
  const ext = extension(file.fileName);

  return (
    <Pressable
      onPress={() => Linking.openURL(fileUrl(file))}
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
