import { Pressable, View } from 'react-native';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';

// One tab of an underlined tab row (put them in a `flex-row border-b border-border` View). `unread`: a badge count.
export function TabButton({
  label,
  active,
  onPress,
  unread = 0,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  unread?: number;
}) {
  return (
    <Pressable
      onPress={onPress}
      className={cn(
        'min-h-[44px] flex-1 flex-row items-center justify-center gap-1.5 border-b-2',
        active ? 'border-foreground' : 'border-transparent',
      )}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={unread > 0 ? `${label}, ${unread} unread` : label}
    >
      <Text className={cn('font-bold', active ? 'text-foreground' : 'text-muted-foreground')}>{label}</Text>
      {unread > 0 && (
        <View className="h-5 min-w-[22px] items-center justify-center rounded-full bg-destructive px-1.5">
          <Text className="text-xs font-bold text-destructive-foreground">{unread > 99 ? '99+' : unread}</Text>
        </View>
      )}
    </Pressable>
  );
}
