import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, PanResponder, Platform, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { Ellipsis, Plus, Search, SlidersHorizontal } from '@/components/icons';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/features/auth/store';
import { getErrorMessage } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { ProjectsStackScreenProps } from '@/navigation/types';
import { Chip } from '../components/Chip';
import { ColumnsSheet } from '../components/ColumnsSheet';
import { MoveSheet } from '../components/MoveSheet';
import { ProjectFormSheet } from '../components/ProjectFormSheet';
import { TicketCard } from '../components/TicketCard';
import { TicketFilterSheet } from '../components/TicketFilterSheet';
import { TicketFormSheet } from '../components/TicketFormSheet';
import { createTicket, deleteProject, updateProject } from '../services/projectApi';
import { useProjectStore } from '../store';
import type { Ticket } from '../types';
import { activeFilterCount, filterTickets, NO_FILTERS, swipeAction, type TicketFilters } from '../utils';

export function ProjectBoardScreen({ route, navigation }: ProjectsStackScreenProps<'ProjectBoard'>) {
  const { colors } = useTheme();
  const { projectId } = route.params;
  const project = useProjectStore(s => (s.current?.id === projectId ? s.current : null));
  const isLoading = useProjectStore(s => s.isLoading);
  const error = useProjectStore(s => s.error);
  const openProject = useProjectStore(s => s.openProject);
  const closeProject = useProjectStore(s => s.closeProject);
  const loadMoreTickets = useProjectStore(s => s.loadMoreTickets);
  const hasMore = useProjectStore(s => s.hasMore);
  const loadingMore = useProjectStore(s => s.loadingMore);
  const myId = useAuthStore(s => s.user?.id);
  const [columnId, setColumnId] = useState<string | null>(null);
  const [filters, setFilters] = useState<TicketFilters>(NO_FILTERS);
  const [sheet, setSheet] = useState<'ticket' | 'edit' | 'columns' | 'filter' | null>(null);
  const [moving, setMoving] = useState<Ticket | null>(null);

  useEffect(() => {
    openProject(projectId);
    return closeProject;
  }, [projectId, openProject, closeProject]);

  // The project can be deleted elsewhere (socket clears `current`) once it had loaded.
  const columns = useMemo(() => project?.columns ?? [], [project?.columns]);
  const active = columns.find(c => c.id === columnId) ?? columns[0];
  const activeIndex = active ? columns.indexOf(active) : -1;
  const filterCount = activeFilterCount(filters);
  const filtering = filterCount > 0 || !!filters.query.trim();
  // Filtered tickets per column: the open list and every tab count follow the filters.
  const visible = useMemo(
    () => new Map(columns.map(c => [c.id, filtering ? filterTickets(c.tickets ?? [], filters, myId) : c.tickets ?? []])),
    [columns, filtering, filters, myId],
  );
  const tickets = (active && visible.get(active.id)) || [];

  // Filters only see loaded tickets, so while filtering, page every column to the end (as web does for List view).
  // Keyed on loaded counts, not in-flight flags, so a failed page stops instead of retrying forever.
  const loadedSig = columns.map(c => `${c.tickets?.length ?? 0}${hasMore[c.id] ? '+' : ''}`).join();
  useEffect(() => {
    if (filtering) columns.forEach(c => hasMore[c.id] && loadMoreTickets(c.id));
  }, [filtering, loadedSig]); // eslint-disable-line react-hooks/exhaustive-deps

  // Swipe: the list follows the finger; a light swipe slides to the next/previous column; a hard flick right, or a swipe right on the first column, goes back.
  // iOS's native swipe-back is off for this screen (MainTabs.tsx) so it can't steal the gesture.
  const { width } = useWindowDimensions();
  const tx = useSharedValue(0);
  const listStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));
  const swipeRef = useRef({ move: (_dx: number) => {}, end: (_dx: number, _vx: number) => {} });
  useEffect(() => {
    const prev = columns[activeIndex - 1];
    const next = columns[activeIndex + 1];
    swipeRef.current = {
      // Rubber-band past the last column; dragging right always leads somewhere (previous column or back).
      move: dx => (tx.value = dx < 0 && !next ? dx * 0.3 : dx),
      end: (dx, vx) => {
        const action = swipeAction(dx, vx, width, !!prev, !!next);
        const target = action === 'next' ? next : action === 'prev' ? prev : undefined;
        if (action === 'back') navigation.goBack();
        if (!target) {
          tx.value = withTiming(0, { duration: 180 });
          return;
        }
        tx.value = withTiming(action === 'next' ? -width : width, { duration: 160 }, done => {
          'worklet';
          if (done) scheduleOnRN(setColumnId, target.id);
        });
      },
    };
  });
  const swipe = useMemo(
    () =>
      PanResponder.create({
        // Capture only clearly horizontal drags so vertical scrolling and taps keep working.
        onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_, g) => swipeRef.current.move(g.dx),
        onPanResponderRelease: (_, g) => swipeRef.current.end(g.dx, g.vx),
        onPanResponderTerminate: () => swipeRef.current.end(0, 0),
      }),
    [],
  );

  // Slide the new column in from the side it came from (swipe or chip tap). Ignores reorders of the same column.
  const shownId = useRef(active?.id);
  useLayoutEffect(() => {
    const from = columns.findIndex(c => c.id === shownId.current);
    shownId.current = active?.id;
    const dir = from === -1 ? 0 : Math.sign(activeIndex - from);
    if (dir) tx.value = withSequence(withTiming(dir * width, { duration: 0 }), withTiming(0, { duration: 200 }));
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the active chip visible when switching by swipe.
  const chipsRef = useRef<ScrollViewInstance>(null);
  const chipX = useRef<Record<string, number>>({});
  useEffect(() => {
    const x = active ? chipX.current[active.id] : undefined;
    if (x !== undefined) chipsRef.current?.scrollTo({ x: Math.max(0, x - 16), animated: true });
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleMove = async (ticket: Ticket, toColumnId: string) => {
    setMoving(null);
    try {
      await useProjectStore.getState().moveTicketTo(ticket, toColumnId);
    } catch (err) {
      Alert.alert('Move failed', getErrorMessage(err, 'Please try again.'));
    }
  };

  const confirmDelete = () =>
    Alert.alert('Delete project?', `"${project?.name}" and all its tickets will be permanently deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteProject(projectId);
            useProjectStore.getState().removeProject(projectId);
            navigation.goBack();
          } catch (err) {
            Alert.alert('Delete failed', getErrorMessage(err, 'Please try again.'));
          }
        },
      },
    ]);

  const openMenu = () => {
    const items = [
      { label: 'Edit project', run: () => setSheet('edit') },
      { label: 'Manage columns', run: () => setSheet('columns') },
      { label: 'Delete project', run: confirmDelete, destructive: true },
    ];
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...items.map(i => i.label), 'Cancel'], cancelButtonIndex: items.length, destructiveButtonIndex: 2 },
        i => items[i]?.run(),
      );
    } else {
      Alert.alert(project?.name ?? 'Project', undefined, [
        ...items.map(i => ({ text: i.label, onPress: i.run, style: i.destructive ? ('destructive' as const) : undefined })),
        { text: 'Cancel', style: 'cancel' as const },
      ]);
    }
  };

  const header = (
    <ScreenHeader
      title={project ? `${project.icon || '📋'} ${project.name}` : 'Project'}
      onBack={navigation.goBack}
      right={
        project && (
          <Button variant="ghost" size="icon" onPress={openMenu} accessibilityLabel="Project options">
            <Ellipsis size={22} color={colors.foreground} />
          </Button>
        )
      }
    />
  );

  if (!project) {
    return (
      <SafeAreaView className="flex-1 bg-background" edges={['top']}>
        {header}
        <View className="flex-1 items-center justify-center gap-4 p-6">
          {error ? (
            <>
              <Text className="text-center text-muted-foreground">{error}</Text>
              <Button variant="outline" onPress={() => openProject(projectId)}>
                <Text>Retry</Text>
              </Button>
            </>
          ) : isLoading ? (
            <ActivityIndicator color={colors.mutedForeground} />
          ) : (
            <Text className="text-muted-foreground">This project is no longer available.</Text>
          )}
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top']}>
      {header}
      <View className="h-14 justify-center">
        <ScrollView
          ref={chipsRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="items-center gap-2 px-4"
        >
          {columns.map(c => (
            <View key={c.id} onLayout={e => (chipX.current[c.id] = e.nativeEvent.layout.x)}>
              <Chip
                // Only the newest page is loaded, so the count is a lower bound until the column is fully paged.
                label={`${c.name} ${visible.get(c.id)?.length ?? 0}${hasMore[c.id] ? '+' : ''}`}
                color={c.color || undefined}
                selected={c.id === active?.id}
                onPress={() => setColumnId(c.id)}
              />
            </View>
          ))}
        </ScrollView>
      </View>
      <View className="flex-row items-center gap-2 px-4 pb-3">
        <View className="flex-1 justify-center">
          <Input
            value={filters.query}
            onChangeText={query => setFilters(f => ({ ...f, query }))}
            placeholder="Search tickets"
            className="h-10 border-0 bg-muted pl-10"
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
          <View className="absolute left-3 top-3" pointerEvents="none">
            <Search size={17} color={colors.subtle} />
          </View>
        </View>
        <Pressable
          onPress={() => setSheet('filter')}
          className={cn('h-10 flex-row items-center gap-1.5 rounded-md px-3 active:opacity-70', filterCount ? 'bg-accent' : 'bg-muted')}
          accessibilityRole="button"
          accessibilityLabel={filterCount ? `Filters, ${filterCount} active` : 'Filters'}
        >
          <SlidersHorizontal size={17} color={filterCount ? colors.accentForeground : colors.mutedForeground} />
          {filterCount > 0 && <Text className="text-sm font-bold text-accent-foreground">{filterCount}</Text>}
        </Pressable>
      </View>

      {columns.length === 0 ? (
        <View className="flex-1 items-center gap-3 p-6">
          <Text className="text-center text-muted-foreground">This project has no columns yet.</Text>
          <Button onPress={() => setSheet('columns')}>
            <Text>Add a column</Text>
          </Button>
        </View>
      ) : (
        <Animated.View style={[styles.fill, listStyle]} {...swipe.panHandlers}>
          <FlashList
            data={tickets}
            keyExtractor={t => t.id}
            refreshing={isLoading}
            onRefresh={() => openProject(projectId)}
            contentContainerClassName="pb-24"
            onEndReached={() => active && loadMoreTickets(active.id)}
            onEndReachedThreshold={0.5}
            ListFooterComponent={
              active && loadingMore[active.id] ? <ActivityIndicator className="my-4" color={colors.mutedForeground} /> : null
            }
            renderItem={({ item }) => (
              <TicketCard
                ticket={item}
                onPress={() => navigation.navigate('TicketDetail', { projectId, ticketId: item.id })}
                onLongPress={() => setMoving(item)}
                status={active && { name: active.name, color: active.color }}
                onStatusPress={() => setMoving(item)}
              />
            )}
            ListEmptyComponent={
              active && loadingMore[active.id] ? null : (
                <Text className="mt-10 text-center text-muted-foreground">
                  {filtering ? 'No matching tickets.' : 'No tickets in this column.'}
                </Text>
              )
            }
          />
        </Animated.View>
      )}

      {!!active && (
        <Pressable
          onPress={() => setSheet('ticket')}
          className="absolute bottom-6 right-4 h-14 w-14 items-center justify-center rounded-2xl bg-primary shadow-lg shadow-overlay/20 active:bg-primary/90"
          accessibilityRole="button"
          accessibilityLabel="New ticket"
        >
          <Plus size={26} color={colors.primaryForeground} strokeWidth={2.25} />
        </Pressable>
      )}

      <TicketFormSheet
        visible={sheet === 'ticket'}
        onClose={() => setSheet(null)}
        onSubmit={async input => {
          if (!active) return;
          const t = await createTicket(projectId, { ...input, columnId: active.id, title: input.title ?? '' });
          useProjectStore.getState().addTicket(t);
          setSheet(null);
        }}
      />
      <ProjectFormSheet
        visible={sheet === 'edit'}
        project={project}
        onClose={() => setSheet(null)}
        onSubmit={async input => {
          useProjectStore.getState().upsertProject(await updateProject(projectId, input));
          setSheet(null);
        }}
      />
      <TicketFilterSheet visible={sheet === 'filter'} filters={filters} onChange={setFilters} onClose={() => setSheet(null)} />
      <ColumnsSheet visible={sheet === 'columns'} projectId={projectId} onClose={() => setSheet(null)} />
      <MoveSheet
        visible={!!moving}
        currentColumnId={moving?.columnId}
        onClose={() => setMoving(null)}
        onPick={id => moving && handleMove(moving, id)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
