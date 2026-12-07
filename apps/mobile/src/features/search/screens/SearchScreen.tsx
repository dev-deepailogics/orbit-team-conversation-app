import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import {
  BackHandler,
  Keyboard,
  Pressable,
  StatusBar,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ArrowRight,
  ChevronRight,
  CircleX,
  Files,
  History,
  Search,
  X,
  type LucideIcon,
} from '@/components/icons';
import type { Channel } from '@orbit/types';
import { Sheet } from '@/components/Sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/features/auth/store';
import { PresenceAvatar } from '@/features/availability/components/PresenceAvatar';
import { useOpenChannel } from '@/features/workspaces/hooks/useOpenChannel';
import { useWorkspaceStore } from '@/features/workspaces/store';
import {
  channelLabel,
  pendingDMUserId,
  splitChannels,
} from '@/features/workspaces/utils';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { TabScreenProps } from '@/navigation/types';
import { ConversationRow } from '../components/ConversationRow';
import { SearchResults } from '../components/SearchResults';
import { useRecentSearchStore } from '../store';
import type { SearchFilters, SearchMessage } from '../types';
import { DEFAULT_FILTERS } from '../utils';

const QUICK_MATCHES = 20;
const RECENT_CONVERSATIONS = 20;
const EMPTY: never[] = [];

// Slack's Search tab. Three states: landing (recents), typing (quick matches), and results (after submit).
export function SearchScreen({ navigation }: TabScreenProps<'Search'>) {
  const { colors } = useTheme();
  const isFocused = useIsFocused();
  const me = useAuthStore(s => s.user);
  const myId = me?.id;
  const workspaceId = useWorkspaceStore(s => s.current?.id);
  const channels = useWorkspaceStore(s => s.current?.channels) ?? EMPTY;
  const members = useWorkspaceStore(s => s.current?.members) ?? EMPTY;
  const recent = useRecentSearchStore(s => s.recent);
  const loadRecent = useRecentSearchStore(s => s.load);
  const addRecent = useRecentSearchStore(s => s.add);
  const clearRecent = useRecentSearchStore(s => s.clear);
  const openChannel = useOpenChannel();

  const [text, setText] = useState('');
  const [query, setQuery] = useState<string | null>(null); // submitted query; null = nothing searched yet
  const [editing, setEditing] = useState(false);
  const [filters, setFilters] = useState<SearchFilters>(DEFAULT_FILTERS);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [showRecent, setShowRecent] = useState(false);

  // The search button swaps the title for the field; focus it so the keyboard comes straight up.
  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);
  const mode = editing ? 'typing' : query !== null ? 'results' : 'landing';

  const reset = useCallback(() => {
    Keyboard.dismiss();
    setText('');
    setQuery(null);
    setEditing(false);
    setFilters(DEFAULT_FILTERS);
  }, []);

  // From/In ids and recents belong to one workspace.
  useEffect(() => {
    reset();
    if (workspaceId) loadRecent(workspaceId);
  }, [workspaceId, loadRecent, reset]);

  // Android back steps out of a search before leaving the tab.
  useFocusEffect(
    useCallback(() => {
      if (mode === 'landing') return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        reset();
        return true;
      });
      return () => sub.remove();
    }, [mode, reset]),
  );

  const split = useMemo(
    () => splitChannels(channels, myId, members),
    [channels, myId, members],
  );

  // ponytail: "recent" = most recently updated conversations; track opened conversations if this feels off.
  const recentConversations = useMemo(
    () =>
      [
        ...split.dms.filter(c => c.type === 'DIRECT' && !pendingDMUserId(c)),
        ...split.channels,
      ]
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
        .slice(0, RECENT_CONVERSATIONS),
    [split],
  );

  const quickMatches = useMemo(() => {
    const t = text.trim().toLowerCase();
    if (!t) return [];
    return [...split.dms.filter(c => c.type === 'DIRECT'), ...split.channels]
      .filter(c => channelLabel(c, myId).toLowerCase().includes(t))
      .slice(0, QUICK_MATCHES);
  }, [split, text, myId]);

  const submit = (q: string, patch: Partial<SearchFilters> = {}) => {
    Keyboard.dismiss();
    const trimmed = q.trim();
    if (trimmed) addRecent(trimmed);
    setText(trimmed);
    setQuery(trimmed);
    setFilters(f => ({ ...f, ...patch }));
    setEditing(false);
  };

  const openConversation = useCallback(
    (c: Channel) => {
      Keyboard.dismiss();
      openChannel(c);
    },
    [openChannel],
  );

  const openMessage = useCallback(
    (m: SearchMessage) =>
      m.parentMessageId
        ? navigation.navigate('Thread', {
            channelId: m.channelId,
            messageId: m.parentMessageId,
          })
        : navigation.navigate('Channel', {
            channelId: m.channelId,
            messageId: m.id,
          }),
    [navigation],
  );

  const changeFilters = useCallback(
    (patch: Partial<SearchFilters>) => setFilters(f => ({ ...f, ...patch })),
    [],
  );

  return (
    <SafeAreaView className="flex-1 bg-brand" edges={['top']}>
      {isFocused && <StatusBar barStyle="light-content" />}

      {mode === 'landing' ? (
        <View className="min-h-[60px] flex-row items-center gap-3 px-4 pb-3 pt-2">
          <Text className="flex-1 text-2xl font-black text-brand-foreground">
            Search
          </Text>
          {!!me && (
            <PresenceAvatar
              name={me.displayName}
              url={me.avatarUrl}
              className="h-9 w-9 rounded-full"
              ringClassName="border-brand"
            />
          )}
          <RoundButton
            Icon={Search}
            label="Search"
            onPress={() => setEditing(true)}
            disabled={!workspaceId}
          />
        </View>
      ) : (
        <View className="min-h-[60px] flex-row items-center gap-3 px-4 pb-3 pt-2">
          <View className="h-11 flex-1 flex-row items-center gap-2 rounded-full border border-brand-foreground/20 bg-brand-foreground/10 pl-3.5 pr-1.5">
            <Search size={19} color={colors.brandForeground} strokeWidth={2} />
            <Input
              ref={inputRef}
              className="h-11 flex-1 border-0 bg-transparent px-0 text-lg text-brand-foreground"
              placeholderTextColor={colors.brandForeground}
              selectionColor={colors.brandForeground}
              cursorColor={colors.brandForeground}
              placeholder="Search"
              value={text}
              onChangeText={setText}
              onFocus={() => setEditing(true)}
              onSubmitEditing={() => submit(text)}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search"
            />
            {!!text && (
              <Pressable
                onPress={() => {
                  setText('');
                  inputRef.current?.focus();
                }}
                hitSlop={10}
                className="p-1.5"
                accessibilityLabel="Clear search text"
              >
                <CircleX
                  size={22}
                  color={colors.brand}
                  fill={colors.brandForeground}
                />
              </Pressable>
            )}
          </View>
          <RoundButton Icon={X} label="Close search" onPress={reset} />
        </View>
      )}

      <View className="flex-1 overflow-hidden rounded-t-2xl bg-background">
        {mode === 'results' && workspaceId ? (
          <SearchResults
            workspaceId={workspaceId}
            myId={myId}
            channels={channels}
            members={members}
            query={query ?? ''}
            filters={filters}
            onChangeFilters={changeFilters}
            onOpenMessage={openMessage}
            onOpenChannel={openConversation}
          />
        ) : mode === 'typing' && text.trim() ? (
          <FlashList
            data={quickMatches}
            keyExtractor={c => c.id}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            ListHeaderComponent={
              <Pressable
                onPress={() => submit(text)}
                className="min-h-[56px] flex-row items-center gap-4 px-4 active:bg-muted"
                accessibilityRole="button"
                accessibilityLabel={`Search for ${text.trim()}`}
              >
                <View className="w-10 items-center">
                  <Search size={22} color={colors.foreground} />
                </View>
                <Text className="flex-1 text-lg" numberOfLines={1}>
                  <Text className="text-lg font-bold">{text.trim()}</Text>
                  <Text className="text-muted-foreground">
                    {' '}
                    · Search in Orbit
                  </Text>
                </Text>
                <ArrowRight size={20} color={colors.foreground} />
              </Pressable>
            }
            renderItem={({ item }) => (
              <ConversationRow
                channel={item}
                myId={myId}
                term={text}
                onPress={openConversation}
              />
            )}
          />
        ) : (
          // Landing, and the focused-but-empty field (Slack keeps the same list under the keyboard).
          <FlashList
            data={recentConversations}
            keyExtractor={c => c.id}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            ListHeaderComponent={
              <View className="mb-1 border-b border-border py-1">
                <LinkRow
                  Icon={History}
                  label="Recent Searches"
                  chevron
                  onPress={() => setShowRecent(true)}
                  disabled={!workspaceId}
                />
                <LinkRow
                  Icon={Files}
                  label="Recent Files"
                  chevron
                  onPress={() => submit('', { type: 'files' })}
                  disabled={!workspaceId}
                />
              </View>
            }
            renderItem={({ item }) => (
              <ConversationRow
                channel={item}
                myId={myId}
                onPress={openConversation}
              />
            )}
            ListEmptyComponent={
              <Text className="px-6 py-12 text-center text-muted-foreground">
                {workspaceId
                  ? 'Your conversations will show up here.'
                  : 'Join a workspace from Home to search.'}
              </Text>
            }
          />
        )}
      </View>

      <Sheet
        visible={showRecent}
        title="Recent searches"
        onClose={() => setShowRecent(false)}
      >
        {recent.length ? (
          <View>
            {recent.map(q => (
              <LinkRow
                key={q}
                Icon={History}
                label={q}
                onPress={() => {
                  setShowRecent(false);
                  submit(q);
                }}
              />
            ))}
            <Button variant="ghost" className="mt-2" onPress={clearRecent}>
              <Text className="text-link">Clear recent searches</Text>
            </Button>
          </View>
        ) : (
          <Text className="py-6 text-center text-muted-foreground">
            Searches you run will show up here.
          </Text>
        )}
      </Sheet>
    </SafeAreaView>
  );
}

function RoundButton({
  Icon,
  label,
  onPress,
  disabled,
}: {
  Icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      className={cn(
        'h-11 w-11 items-center justify-center rounded-full border border-brand-foreground/20 bg-brand-foreground/10 active:opacity-70',
        disabled && 'opacity-40',
      )}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={22} color={colors.brandForeground} strokeWidth={2} />
    </Pressable>
  );
}

function LinkRow({
  Icon,
  label,
  onPress,
  chevron,
  disabled,
}: {
  Icon: LucideIcon;
  label: string;
  onPress: () => void;
  chevron?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      className="min-h-[56px] flex-row items-center gap-4 px-4 active:bg-muted"
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View className="w-10 items-center">
        <Icon size={22} color={colors.foreground} />
      </View>
      <Text className="flex-1 text-lg" numberOfLines={1}>
        {label}
      </Text>
      {chevron && <ChevronRight size={20} color={colors.mutedForeground} />}
    </Pressable>
  );
}
