import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';

interface Props {
  label: string;
  selected: boolean;
  onPress: () => void;
  leading?: ReactNode;
}

// One option in a single-choice list: label left, radio circle right (Slack's filter sheets).
export function RadioRow({ label, selected, onPress, leading }: Props) {
  return (
    <Pressable
      onPress={onPress}
      className="min-h-[52px] flex-row items-center gap-3 active:opacity-70"
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
    >
      {leading}
      <Text className="flex-1 text-lg" numberOfLines={1}>
        {label}
      </Text>
      <View className={cn('h-6 w-6 items-center justify-center rounded-full border-2', selected ? 'border-link' : 'border-subtle')}>
        {selected && <View className="h-3 w-3 rounded-full bg-link" />}
      </View>
    </Pressable>
  );
}
