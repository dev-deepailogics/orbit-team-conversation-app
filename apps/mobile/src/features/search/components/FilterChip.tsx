import type { ReactNode } from 'react';
import { Pressable } from 'react-native';
import { ChevronDown } from '@/components/icons';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

interface Props {
  label: string;
  onPress: () => void;
  // Filled: the result type chip, or a filter that's on.
  active?: boolean;
  dropdown?: boolean;
  icon?: ReactNode;
}

// Slack's search filter pill: outlined, filled when set, chevron when it opens a picker.
export function FilterChip({ label, onPress, active, dropdown, icon }: Props) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      className={cn(
        'h-10 flex-row items-center gap-1.5 rounded-xl border px-3.5 active:opacity-70',
        active ? 'border-transparent bg-accent' : 'border-border bg-background',
      )}
    >
      {icon}
      <Text className={cn('max-w-[160px] font-medium', active ? 'text-accent-foreground' : 'text-muted-foreground')} numberOfLines={1}>
        {label}
      </Text>
      {dropdown && <ChevronDown size={16} strokeWidth={2.25} color={active ? colors.accentForeground : colors.mutedForeground} />}
    </Pressable>
  );
}
