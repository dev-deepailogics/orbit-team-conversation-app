import { useCallback, useRef } from 'react';
import { Alert } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { Channel } from '@orbit/types';
import { useAuthStore } from '@/features/auth/store';
import { getErrorMessage } from '@/lib/api';
import type { RootStackParamList } from '@/navigation/types';
import { openDirectMessage } from '../services/workspaceApi';
import { useWorkspaceStore } from '../store';
import { dmPeerId, pendingDMUserId } from '../utils';

type Navigation = NativeStackNavigationProp<RootStackParamList>;

// Opens the 1:1 DM with a user (yourself → notes to self), creating it on the server if there isn't one yet.
export function useOpenDirectMessage() {
  const navigation = useNavigation<Navigation>();
  const busy = useRef(false);

  return useCallback(
    async (userId: string) => {
      const { current, upsertChannel } = useWorkspaceStore.getState();
      if (busy.current || !current) return;
      const myId = useAuthStore.getState().user?.id;
      const show = (channelId: string) => {
        // Already looking at it (e.g. a mention of the person you're DMing): nothing to open.
        const top = navigation.getState()?.routes.at(-1);
        if (top?.name === 'Channel' && (top.params as RootStackParamList['Channel']).channelId === channelId) return;
        navigation.push('Channel', { channelId });
      };

      const existing = current.channels.find(c => c.type === 'DIRECT' && c.members?.length && dmPeerId(c, myId) === userId);
      if (existing) return show(existing.id);

      busy.current = true;
      try {
        const dm = await openDirectMessage(current.id, userId);
        upsertChannel(dm);
        show(dm.id);
      } catch (err) {
        Alert.alert('Could not open conversation', getErrorMessage(err, 'Please try again.'));
      } finally {
        busy.current = false;
      }
    },
    [navigation],
  );
}

// Opens a channel row; placeholder DM rows (see splitChannels) create the real DM first.
export function useOpenChannel() {
  const navigation = useNavigation<Navigation>();
  const openDM = useOpenDirectMessage();

  return async (channel: Channel) => {
    const userId = pendingDMUserId(channel);
    if (!userId) return navigation.navigate('Channel', { channelId: channel.id });
    return openDM(userId);
  };
}
