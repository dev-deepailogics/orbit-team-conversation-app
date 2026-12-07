import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type {
  CompositeScreenProps,
  NavigatorScreenParams,
} from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type TabParamList = {
  Home: undefined;
  DMs: undefined;
  Search: undefined;
  Projects: NavigatorScreenParams<ProjectsStackParamList> | undefined;
  More: undefined;
};

// Stack inside the Projects tab, so the tab bar stays visible on the board.
export type ProjectsStackParamList = {
  ProjectList: undefined;
  ProjectBoard: { projectId: string };
};

export type RootStackParamList = {
  Login: undefined;
  Register: undefined;
  Main: NavigatorScreenParams<TabParamList>;
  // messageId: scroll to and highlight this message once loaded.
  Channel: { channelId: string; messageId?: string };
  Thread: { channelId: string; messageId: string };
  NewMessage: undefined;
  AdminConsole: undefined;
  WorkspaceControl: undefined;
  TicketDetail: { projectId: string; ticketId: string };
};

export type ScreenProps<T extends keyof RootStackParamList> =
  NativeStackScreenProps<RootStackParamList, T>;

// Tab screens can also push root stack screens (Channel, NewMessage, ...).
export type TabScreenProps<T extends keyof TabParamList> = CompositeScreenProps<
  BottomTabScreenProps<TabParamList, T>,
  NativeStackScreenProps<RootStackParamList>
>;

export type ProjectsStackScreenProps<T extends keyof ProjectsStackParamList> = CompositeScreenProps<
  NativeStackScreenProps<ProjectsStackParamList, T>,
  TabScreenProps<'Projects'>
>;
