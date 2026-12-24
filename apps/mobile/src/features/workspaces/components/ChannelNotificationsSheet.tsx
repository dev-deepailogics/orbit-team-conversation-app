import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Check } from '@/components/icons';
import type { Channel } from '@orbit/types';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/features/auth/store';
import { getErrorMessage } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { setNotificationPreference, type NotificationPreference, type NotificationScope } from '../services/workspaceApi';
import { useWorkspaceStore } from '../store';
import { isDirect, notificationPreferenceOf } from '../utils';

interface Props {
  visible: boolean;
  channel: Channel;
  // The tab open in the conversation: the one section a channel shows. DMs have both.
  tab: NotificationScope;
  onClose: () => void;
}

const SECTION_TITLE: Record<NotificationScope, string> = {
  messages: 'Message notifications',
  bots: 'Bot message notifications',
};

// Messages and bot messages have separate settings. A 1:1 DM has no wider audience to filter, so it has no "Mentions only".
export function ChannelNotificationsSheet({ visible, channel, tab, onClose }: Props) {
  const { colors } = useTheme();
  const myId = useAuthStore(s => s.user?.id);
  const upsertChannel = useWorkspaceStore(s => s.upsertChannel);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const scopes: NotificationScope[] = isDirect(channel) ? ['messages', 'bots'] : [tab];
  const options = (scope: NotificationScope): { value: NotificationPreference; label: string }[] => [
    { value: 'ALL', label: 'All new posts' },
    ...(channel.type === 'DIRECT' ? [] : [{ value: 'MENTIONS' as const, label: 'Mentions only' }]),
    { value: 'MUTED', label: scope === 'bots' ? 'Mute bot messages' : 'Mute messages' },
  ];

  const choose = async (scope: NotificationScope, preference: NotificationPreference) => {
    if (saving || preference === notificationPreferenceOf(channel, myId, scope)) return;
    setError('');
    setSaving(true);
    try {
      await setNotificationPreference(channel.id, preference, scope);
      const field = scope === 'bots' ? 'botNotificationPreference' : 'notificationPreference';
      upsertChannel({ ...channel, members: (channel.members ?? []).map(m => (m.userId === myId ? { ...m, [field]: preference } : m)) });
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to update notifications'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet visible={visible} title="Notifications" onClose={onClose}>
      {scopes.map(scope => {
        const current = notificationPreferenceOf(channel, myId, scope);
        return (
          <View key={scope} className="gap-1">
            <Text className="text-xs font-bold uppercase text-muted-foreground">{SECTION_TITLE[scope]}</Text>
            {options(scope).map(o => (
              <Pressable
                key={o.value}
                onPress={() => choose(scope, o.value)}
                disabled={saving}
                accessibilityRole="radio"
                accessibilityState={{ checked: current === o.value, disabled: saving }}
                className={cn('min-h-[48px] flex-row items-center justify-between rounded-lg px-2 active:bg-muted', saving && 'opacity-60')}
              >
                <Text>{o.label}</Text>
                {current === o.value && <Check size={18} color={colors.primary} />}
              </Pressable>
            ))}
          </View>
        );
      })}
      {!!error && <Text className="text-sm text-destructive">{error}</Text>}
    </Sheet>
  );
}
