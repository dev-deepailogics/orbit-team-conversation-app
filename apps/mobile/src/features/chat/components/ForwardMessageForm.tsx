import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Check, Hash, Lock, VenetianMask } from '@/components/icons';
import type { Message } from '@orbit/types';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/features/auth/store';
import { useWorkspaceStore } from '@/features/workspaces/store';
import {
  channelLabel,
  dmAvatarUrl,
  isDirect,
} from '@/features/workspaces/utils';
import { getErrorMessage } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { forwardMessage, sendMessage } from '../services/chatApi';

interface Props {
  message: Message;
  onDone: () => void;
}

// Same flow as web's ForwardMessageDialog: pick a conversation, optional note (sent first, as its own message).
export function ForwardMessageForm({ message, onDone }: Props) {
  const { colors } = useTheme();
  const myId = useAuthStore(s => s.user?.id);
  const channels = useWorkspaceStore(s => s.current?.channels ?? []);
  const [search, setSearch] = useState('');
  const [targetId, setTargetId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const q = search.trim().toLowerCase();
  const targets = channels.filter(
    c =>
      !c.isArchived &&
      c.id !== message.channelId &&
      (!q || channelLabel(c, myId).toLowerCase().includes(q)),
  );

  const forward = async () => {
    if (!targetId || busy) return;
    setBusy(true);
    try {
      if (note.trim()) await sendMessage(targetId, note.trim());
      await forwardMessage(targetId, message.id);
      onDone();
    } catch (err) {
      setBusy(false);
      Alert.alert(
        'Message not forwarded',
        getErrorMessage(err, 'Please try again.'),
      );
    }
  };

  return (
    <View className="gap-3">
      <Input
        value={search}
        onChangeText={setSearch}
        placeholder="Search channels and people"
        accessibilityLabel="Search channels and people"
      />
      <View className="h-72">
        <FlashList
          data={targets}
          keyExtractor={c => c.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text className="py-6 text-center text-sm text-muted-foreground">
              No matching conversations
            </Text>
          }
          renderItem={({ item: c }) => {
            const label = channelLabel(c, myId);
            const selected = targetId === c.id;
            const Icon = c.isAnonymous
              ? VenetianMask
              : c.type === 'PRIVATE'
              ? Lock
              : Hash;
            return (
              <Pressable
                onPress={() => setTargetId(c.id)}
                className={cn(
                  'min-h-[48px] flex-row items-center gap-3 rounded-lg px-2',
                  selected ? 'bg-accent' : 'active:bg-muted',
                )}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={label}
              >
                {isDirect(c) ? (
                  <Avatar
                    name={label}
                    url={dmAvatarUrl(c, myId)}
                    className="h-8 w-8"
                  />
                ) : (
                  <View className="h-8 w-8 items-center justify-center rounded-lg bg-muted">
                    <Icon size={16} color={colors.mutedForeground} />
                  </View>
                )}
                <Text className="flex-1" numberOfLines={1}>
                  {label}
                </Text>
                {selected && (
                  <Check size={18} color={colors.accentForeground} />
                )}
              </Pressable>
            );
          }}
        />
      </View>
      <Input
        value={note}
        onChangeText={setNote}
        placeholder="Add a message (optional)"
        accessibilityLabel="Add a message"
      />
      <Button onPress={forward} disabled={!targetId || busy}>
        {busy ? (
          <ActivityIndicator color={colors.primaryForeground} />
        ) : (
          <Text>Forward</Text>
        )}
      </Button>
    </View>
  );
}
