import { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { X } from '@/components/icons';
import { DateField } from '@/components/DateField';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { SearchFilters } from '../types';
import { DATE_OPTIONS, FILE_KIND_OPTIONS } from '../utils';
import { RadioRow } from './RadioRow';

type Draft = Pick<SearchFilters, 'date' | 'from' | 'to' | 'fileKind'>;

interface Props {
  visible: boolean;
  filters: SearchFilters;
  onApply: (draft: Draft) => void;
  onClose: () => void;
}

// Slack's "Filter by" page sheet: date range and file type, committed only on Apply.
export function FilterSheet({ visible, filters, onApply, onClose }: Props) {
  const { colors } = useTheme();
  const [draft, setDraft] = useState<Draft>(filters);
  const set = (patch: Partial<Draft>) => setDraft(d => ({ ...d, ...patch }));
  // 'YYYY-MM-DD' strings compare correctly as text.
  const badRange = draft.date === 'custom' && !!draft.from && !!draft.to && draft.from > draft.to;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      // iOS: card over the results, like Slack. Android has no page sheet, so it's full screen.
      presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
      onShow={() => setDraft(filters)}
      onRequestClose={onClose}
    >
      <SafeAreaView className="flex-1 bg-background" edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-4 py-3">
          <Pressable
            onPress={onClose}
            className="h-11 w-11 items-center justify-center rounded-full border border-border bg-muted active:opacity-70"
            accessibilityRole="button"
            accessibilityLabel="Close filters"
          >
            <X size={22} color={colors.foreground} />
          </Pressable>
          <Text className="text-lg font-bold">Filter by</Text>
          <Pressable
            onPress={() => onApply(draft)}
            disabled={badRange}
            className={cn('h-11 justify-center rounded-full border border-border bg-muted px-5 active:opacity-70', badRange && 'opacity-40')}
            accessibilityRole="button"
            accessibilityState={{ disabled: badRange }}
          >
            <Text className="font-bold">Apply</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerClassName="pb-8">
          <View className="px-4 pt-2">
            <Text className="pb-1 font-bold">Date</Text>
            {DATE_OPTIONS.map(o => (
              <RadioRow key={o.value} label={o.label} selected={draft.date === o.value} onPress={() => set({ date: o.value })} />
            ))}
            {draft.date === 'custom' && (
              <View className="gap-3 pb-3 pt-1">
                <DateField label="From" value={draft.from} onChange={from => set({ from })} placeholder="Any start date" />
                <DateField label="To" value={draft.to} onChange={to => set({ to })} placeholder="Any end date" />
                {badRange && <Text className="text-sm text-destructive">“From” must be on or before “To”.</Text>}
              </View>
            )}
          </View>

          <View className="mt-3 border-t border-border px-4 pt-5">
            <Text className="pb-1 font-bold">File type</Text>
            {FILE_KIND_OPTIONS.map(o => (
              <RadioRow
                key={o.value}
                label={o.label}
                selected={draft.fileKind === o.value}
                // Tapping the chosen kind again clears it (radios alone can't be unset).
                onPress={() => set({ fileKind: draft.fileKind === o.value ? null : o.value })}
              />
            ))}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
