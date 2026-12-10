import { useMemo, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Sheet } from '@/components/Sheet';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { RadioRow } from './RadioRow';

export interface PickerOption<T> {
  value: T;
  label: string;
  leading?: ReactNode;
}

interface Props<T> {
  visible: boolean;
  title: string;
  options: PickerOption<T>[];
  value: T;
  onSelect: (value: T) => void;
  onClose: () => void;
}

// Long lists (people, channels) get a search field and a virtualized list.
const SEARCHABLE_FROM = 8;

// Single-choice picker for the From / In / type / sort chips; picking closes it.
export function PickerSheet<T>({ visible, title, options, value, onSelect, onClose }: Props<T>) {
  const [filter, setFilter] = useState('');
  const searchable = options.length > SEARCHABLE_FROM;
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? options.filter(o => o.label.toLowerCase().includes(f)) : options;
  }, [options, filter]);

  const pick = (v: T) => {
    onSelect(v);
    onClose();
  };
  const row = (o: PickerOption<T>) => (
    <RadioRow label={o.label} leading={o.leading} selected={o.value === value} onPress={() => pick(o.value)} />
  );

  return (
    <Sheet visible={visible} title={title} onClose={onClose} onDismiss={() => setFilter('')} fullHeight={searchable}>
      {searchable ? (
        <View className="flex-1 gap-2">
          <Input
            className="h-10 border-0 bg-muted"
            placeholder="Search"
            value={filter}
            onChangeText={setFilter}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
          <FlashList
            data={shown}
            extraData={value}
            keyExtractor={(o, i) => `${String(o.value)}:${i}`}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => row(item)}
            ListEmptyComponent={<Text className="py-8 text-center text-muted-foreground">No matches for “{filter}”.</Text>}
          />
        </View>
      ) : (
        <View>{options.map(o => <View key={String(o.value)}>{row(o)}</View>)}</View>
      )}
    </Sheet>
  );
}
