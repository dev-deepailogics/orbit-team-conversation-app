import { Pressable, View } from 'react-native';
import { FolderOpen, Images, type LucideIcon } from '@/components/icons';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';

interface Props {
  visible: boolean;
  onClose: () => void;
  onDismiss: () => void;
  onPickMedia: () => void;
  onPickFiles: () => void;
}

// Slack's composer "+" sheet: where to attach from. Compression follows the workspace default, switchable per file (HD).
export function AttachSheet({ visible, onClose, onDismiss, onPickMedia, onPickFiles }: Props) {
  const { colors } = useTheme();

  const option = (Icon: LucideIcon, label: string, onPress: () => void) => (
    <Pressable onPress={onPress} className="min-h-[52px] flex-row items-center gap-3 px-4 active:bg-muted" accessibilityRole="button">
      <Icon size={20} color={colors.foreground} />
      <Text className="font-bold">{label}</Text>
    </Pressable>
  );

  return (
    <Sheet visible={visible} title="Attach" onClose={onClose} onDismiss={onDismiss}>
      <View className="overflow-hidden rounded-xl border border-border">
        {option(Images, 'Photos & videos', onPickMedia)}
        <View className="h-px bg-border" />
        {option(FolderOpen, 'Files', onPickFiles)}
      </View>
    </Sheet>
  );
}
