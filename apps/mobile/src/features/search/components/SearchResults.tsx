import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { ChevronDown, Hash, Lock, SlidersHorizontal, VenetianMask } from '@/components/icons';
import type { Attachment, Channel, WorkspaceMember } from '@orbit/types';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { channelLabel, isDirect, pendingDMUserId, splitChannels } from '@/features/workspaces/utils';
import { useTheme } from '@/lib/theme';
import { useMessageSearch } from '../hooks/useMessageSearch';
import type { SearchFilters, SearchMessage } from '../types';
import { MIN_QUERY_LENGTH, SORT_OPTIONS, TYPE_OPTIONS, sheetFilterCount } from '../utils';
import { ConversationRow } from './ConversationRow';
import { FileResult } from './FileResult';
import { FilterChip } from './FilterChip';
import { FilterSheet } from './FilterSheet';
import { MessageResult } from './MessageResult';
import { PickerSheet, type PickerOption } from './PickerSheet';

type Row =
  | { kind: 'message'; message: SearchMessage }
  | { kind: 'file'; file: Attachment; message: SearchMessage }
  | { kind: 'conversation'; channel: Channel };

type Picker = 'type' | 'from' | 'in' | 'sort' | null;

interface Props {
  workspaceId: string;
  myId: string | undefined;
  channels: Channel[];
  members: WorkspaceMember[];
  query: string;
  filters: SearchFilters;
  onChangeFilters: (patch: Partial<SearchFilters>) => void;
  onOpenMessage: (m: SearchMessage) => void;
  onOpenChannel: (c: Channel) => void;
}

const channelIcon = (c: Channel) => (c.isAnonymous ? VenetianMask : c.type === 'PRIVATE' ? Lock : Hash);

export function SearchResults({ workspaceId, myId, channels, members, query, filters, onChangeFilters, onOpenMessage, onOpenChannel }: Props) {
  const { colors } = useTheme();
  const [picker, setPicker] = useState<Picker>(null);
  const [showFilters, setShowFilters] = useState(false);
  const isMessageType = filters.type === 'messages' || filters.type === 'files';
  const search = useMessageSearch(workspaceId, query, filters, isMessageType);
  const term = query.trim();
  const tooShort = term.length > 0 && term.length < MIN_QUERY_LENGTH;

  const byId = useMemo(() => new Map(channels.map(c => [c.id, c])), [channels]);
  const split = useMemo(() => splitChannels(channels, myId, members), [channels, myId, members]);
  const where = (m: SearchMessage) => {
    const c = byId.get(m.channelId);
    return c ? channelLabel(c, myId) : m.channel?.name || 'channel';
  };
  const isDm = (m: SearchMessage) => {
    const c = byId.get(m.channelId);
    return c ? isDirect(c) : m.channel?.type === 'DIRECT' || m.channel?.type === 'GROUP_DIRECT';
  };

  const rows = useMemo<Row[]>(() => {
    if (filters.type === 'messages') return search.messages.map(message => ({ kind: 'message', message }));
    if (filters.type === 'files') {
      return search.messages.flatMap(message =>
        (message.attachments ?? []).filter(a => !a.isDeleted).map(file => ({ kind: 'file' as const, file, message })),
      );
    }
    const t = term.toLowerCase();
    const list = filters.type === 'people' ? split.dms.filter(c => c.type === 'DIRECT') : split.channels;
    return list
      .filter(c => !t || channelLabel(c, myId).toLowerCase().includes(t))
      .map(channel => ({ kind: 'conversation', channel }));
  }, [filters.type, search.messages, split, term, myId]);

  // Picker options. From/In list the workspace's people and conversations.
  const fromOptions = useMemo<PickerOption<string | null>[]>(
    () => [
      { value: null, label: 'Anyone' },
      ...members
        .filter(m => m.user)
        .map(m => {
          const name = m.user!.displayName || m.user!.username;
          return {
            value: m.userId,
            label: m.userId === myId ? `${name} (you)` : name,
            leading: <Avatar name={name} url={m.user!.avatarUrl} className="h-8 w-8" />,
          };
        })
        .sort((a, b) => a.label.localeCompare(b.label)),
    ],
    [members, myId],
  );
  const inOptions = useMemo<PickerOption<string | null>[]>(
    () => [
      { value: null, label: 'Anywhere' },
      ...[...split.channels, ...split.dms.filter(c => !pendingDMUserId(c))].map(c => {
        const Icon = channelIcon(c);
        return {
          value: c.id,
          label: channelLabel(c, myId),
          leading: (
            <View className="h-8 w-8 items-center justify-center rounded-lg bg-muted">
              {isDirect(c) ? <Text className="font-bold text-muted-foreground">@</Text> : <Icon size={16} color={colors.mutedForeground} />}
            </View>
          ),
        };
      }),
    ],
    [split, myId, colors.mutedForeground],
  );

  const fromLabel = fromOptions.find(o => o.value === filters.userId)?.label;
  const inLabel = inOptions.find(o => o.value === filters.channelId)?.label;
  const typeLabel = TYPE_OPTIONS.find(o => o.value === filters.type)!.label;
  const sortLabel = SORT_OPTIONS.find(o => o.value === filters.sort)!.label;
  const sheetCount = sheetFilterCount(filters);
  const hasFilters = !!filters.userId || !!filters.channelId || filters.onlyMine || sheetCount > 0;
  const clearFilters = () =>
    onChangeFilters({ userId: null, channelId: null, onlyMine: false, date: 'any', from: '', to: '', fileKind: null });

  const renderEmpty = () => {
    if (isMessageType) {
      if (search.isLoading) return <ActivityIndicator className="py-12" color={colors.mutedForeground} />;
      if (search.error) {
        return (
          <View className="items-center gap-4 px-6 py-12">
            <Text className="text-center text-muted-foreground">{search.error}</Text>
            <Button variant="outline" onPress={search.retry}>
              <Text>Retry</Text>
            </Button>
          </View>
        );
      }
      if (tooShort) {
        return <Text className="px-6 py-12 text-center text-muted-foreground">Type at least {MIN_QUERY_LENGTH} characters to search {filters.type}.</Text>;
      }
      if (!search.active) {
        return <Text className="px-6 py-12 text-center text-muted-foreground">Type something to search, or pick a person in “From”.</Text>;
      }
    }
    return (
      <View className="items-center gap-2 px-6 py-12">
        <Text className="text-lg font-bold">No results{term ? ` for “${term}”` : ''}</Text>
        <Text className="text-center text-muted-foreground">Try different keywords{hasFilters ? ' or remove some filters' : ''}.</Text>
        {hasFilters && isMessageType && (
          <Button variant="outline" className="mt-2" onPress={clearFilters}>
            <Text>Clear filters</Text>
          </Button>
        )}
      </View>
    );
  };

  const count = isMessageType ? (search.isLoading || search.error ? null : search.total ?? rows.length) : rows.length;

  return (
    <View className="flex-1">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="items-center gap-2 px-4 py-3" className="flex-grow-0">
        <FilterChip label={typeLabel} active dropdown onPress={() => setPicker('type')} />
        {isMessageType && (
          <>
            <View className="mx-1 h-6 w-px bg-border" />
            <FilterChip label={filters.userId ? fromLabel ?? 'From' : 'From'} active={!!filters.userId} dropdown onPress={() => setPicker('from')} />
            <FilterChip label={filters.channelId ? inLabel ?? 'In' : 'In'} active={!!filters.channelId} dropdown onPress={() => setPicker('in')} />
            <FilterChip label="Only my channels" active={filters.onlyMine} onPress={() => onChangeFilters({ onlyMine: !filters.onlyMine })} />
            <FilterChip
              label={sheetCount ? `Filters · ${sheetCount}` : 'Filters'}
              active={sheetCount > 0}
              icon={<SlidersHorizontal size={16} color={sheetCount ? colors.accentForeground : colors.mutedForeground} />}
              onPress={() => setShowFilters(true)}
            />
          </>
        )}
      </ScrollView>

      {count !== null && rows.length > 0 && (
        <View className="flex-row items-center justify-between border-b border-border px-4 pb-3">
          <Text className="text-muted-foreground">
            <Text className="font-bold text-muted-foreground">{count}</Text> {count === 1 ? 'result' : 'results'} found
          </Text>
          {isMessageType && (
            <Pressable onPress={() => setPicker('sort')} hitSlop={10} className="flex-row items-center gap-1 active:opacity-70" accessibilityRole="button">
              <Text className="font-medium text-link">{sortLabel}</Text>
              <ChevronDown size={16} color={colors.link} strokeWidth={2.25} />
            </Pressable>
          )}
        </View>
      )}

      <FlashList
        data={search.isLoading ? [] : rows}
        getItemType={r => r.kind}
        keyExtractor={r => (r.kind === 'conversation' ? r.channel.id : r.kind === 'file' ? `${r.message.id}:${r.file.id}` : r.message.id)}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onEndReached={isMessageType ? search.loadMore : undefined}
        onEndReachedThreshold={0.5}
        renderItem={({ item }) =>
          item.kind === 'message' ? (
            <MessageResult message={item.message} where={where(item.message)} isDm={isDm(item.message)} term={term} onPress={onOpenMessage} />
          ) : item.kind === 'file' ? (
            <FileResult file={item.file} where={where(item.message)} createdAt={item.message.createdAt} term={term} />
          ) : (
            <ConversationRow channel={item.channel} myId={myId} term={term} onPress={onOpenChannel} />
          )
        }
        ListEmptyComponent={renderEmpty}
        ListFooterComponent={search.isLoadingMore ? <ActivityIndicator className="py-6" color={colors.mutedForeground} /> : null}
      />

      <PickerSheet
        visible={picker === 'type'}
        title="Search for"
        options={TYPE_OPTIONS}
        value={filters.type}
        onSelect={type => onChangeFilters({ type })}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        visible={picker === 'sort'}
        title="Sort by"
        options={SORT_OPTIONS}
        value={filters.sort}
        onSelect={sort => onChangeFilters({ sort })}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        visible={picker === 'from'}
        title="From"
        options={fromOptions}
        value={filters.userId}
        onSelect={userId => onChangeFilters({ userId })}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        visible={picker === 'in'}
        title="In"
        options={inOptions}
        value={filters.channelId}
        onSelect={channelId => onChangeFilters({ channelId })}
        onClose={() => setPicker(null)}
      />
      <FilterSheet
        visible={showFilters}
        filters={filters}
        onClose={() => setShowFilters(false)}
        onApply={draft => {
          setShowFilters(false);
          onChangeFilters(draft);
        }}
      />
    </View>
  );
}
