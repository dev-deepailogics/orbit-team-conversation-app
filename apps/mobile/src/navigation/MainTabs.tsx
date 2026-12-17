import { useEffect } from 'react';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { CircleEllipsis, House, MessagesSquare, Search, SquareKanban, type LucideIcon } from '@/components/icons';
import { useAvailabilityStore } from '@/features/availability/store';
import { closeFilePreview } from '@/features/chat/filePreview';
import { useChatStore } from '@/features/chat/store';
import { useRealtime } from '@/features/chat/hooks/useRealtime';
import { DMsScreen } from '@/features/dms/screens/DMsScreen';
import { ProjectBoardScreen } from '@/features/projects/screens/ProjectBoardScreen';
import { ProjectsScreen } from '@/features/projects/screens/ProjectsScreen';
import { useProjectStore } from '@/features/projects/store';
import { MoreScreen } from '@/features/profile/screens/MoreScreen';
import { SearchScreen } from '@/features/search/screens/SearchScreen';
import { HomeScreen } from '@/features/workspaces/screens/HomeScreen';
import { useWorkspaceStore } from '@/features/workspaces/store';
import { isDirect } from '@/features/workspaces/utils';
import { FONTS, useTheme } from '@/lib/theme';
import type { ProjectsStackParamList, TabParamList } from './types';

const Tab = createBottomTabNavigator<TabParamList>();
const ProjectsStack = createNativeStackNavigator<ProjectsStackParamList>();

// The board lives inside the Projects tab so the tab bar stays; ticket detail is still a root screen (full height for its composer).
function ProjectsTab() {
  return (
    <ProjectsStack.Navigator screenOptions={{ headerShown: false }}>
      <ProjectsStack.Screen name="ProjectList" component={ProjectsScreen} />
      {/* Swipes on the board switch columns; a hard flick right (or any swipe right on the first column) goes back. */}
      <ProjectsStack.Screen name="ProjectBoard" component={ProjectBoardScreen} options={{ gestureEnabled: false }} />
    </ProjectsStack.Navigator>
  );
}

// Slack's tab bar: line icons, heavier stroke on the active tab.
const icon =
  (Icon: LucideIcon) =>
  ({ focused, color }: { focused: boolean; color: string }) => <Icon size={24} color={color} strokeWidth={focused ? 2.25 : 1.75} />;

// Signed-in shell: owns the session-scoped data (workspace, socket) so sign-out tears it all down.
export function MainTabs() {
  const { colors } = useTheme();
  const load = useWorkspaceStore(s => s.load);
  const dmUnread = useWorkspaceStore(s =>
    (s.current?.channels ?? []).filter(isDirect).reduce((n, c) => n + (s.unread[c.id] ?? 0), 0),
  );

  useRealtime();

  useEffect(() => {
    load();
    useAvailabilityStore.getState().load();
    return () => {
      useAvailabilityStore.getState().reset();
      useWorkspaceStore.getState().reset();
      useChatStore.getState().reset();
      useProjectStore.getState().reset();
      closeFilePreview();
    };
  }, [load]);

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.foreground,
        tabBarInactiveTintColor: colors.subtle,
        tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
        tabBarLabelStyle: { fontFamily: FONTS.semibold, fontSize: 11 },
        tabBarBadgeStyle: { backgroundColor: colors.destructive, color: colors.destructiveForeground, fontFamily: FONTS.semibold, fontSize: 11 },
      }}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ tabBarIcon: icon(House) }} />
      <Tab.Screen
        name="DMs"
        component={DMsScreen}
        options={{ tabBarIcon: icon(MessagesSquare), tabBarBadge: dmUnread || undefined }}
      />
      <Tab.Screen name="Search" component={SearchScreen} options={{ tabBarIcon: icon(Search) }} />
      <Tab.Screen name="Projects" component={ProjectsTab} options={{ tabBarIcon: icon(SquareKanban) }} />
      <Tab.Screen name="More" component={MoreScreen} options={{ tabBarIcon: icon(CircleEllipsis) }} />
    </Tab.Navigator>
  );
}
