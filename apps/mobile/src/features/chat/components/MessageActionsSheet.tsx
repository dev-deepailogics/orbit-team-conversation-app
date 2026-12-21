import { useState } from 'react';
import { Alert, Pressable, View, useWindowDimensions } from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import { EmojiKeyboard } from 'rn-emoji-keyboard';
import { Copy, Forward, MessageSquareText, Pencil, SmilePlus, Trash2, type LucideIcon } from '@/components/icons';
import type { Message } from '@orbit/types';
import { Sheet } from '@/components/Sheet';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/features/auth/store';
import { useWorkspaceStore } from '@/features/workspaces/store';
import { getErrorMessage } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { deleteMessage } from '../services/chatApi';
import { useChatStore } from '../store';
import { messagePermissions, senderName } from '../utils';
import { EditMessageForm } from './EditMessageForm';
import { ForwardMessageForm } from './ForwardMessageForm';

// Same quick picks as Slack's long-press menu; the last button opens the full picker.
const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '✅'];

const TITLES: Partial<Record<string, string>> = { edit: 'Edit message', forward: 'Forward message', emoji: 'Add reaction' };

interface Props {
  message: Message | null;
  onClose: () => void;
  onReact: (m: Message, emoji: string) => void;
  onReplyInThread?: (m: Message) => void;
}

export function MessageActionsSheet({ message, onClose, onReact, onReplyInThread }: Props) {
  const { colors } = useTheme();
  const myId = useAuthStore(s => s.user?.id);
  const isSuperAdmin = useAuthStore(s => s.user?.systemRole === 'SUPER_ADMIN');
  const wsRole = useWorkspaceStore(s => s.current?.members.find(m => m.userId === myId)?.role);
  const updateMessage = useChatStore(s => s.updateMessage);
  // Edit / forward / emoji swap this sheet's content instead of opening a second modal, which iOS won't stack mid-dismiss.
  const [mode, setMode] = useState<'actions' | 'edit' | 'forward' | 'emoji'>('actions');
  // The server refuses forwards out of anonymous channels (it would expose the author).
  const fromAnonymous = useWorkspaceStore(s => !!s.current?.channels.find(c => c.id === message?.channelId)?.isAnonymous);
  const { height } = useWindowDimensions();
  if (!message) return null;

  const { canEdit, canDelete } = messagePermissions(message, myId, isSuperAdmin || wsRole === 'OWNER' || wsRole === 'ADMIN');
  const close = () => {
    setMode('actions');
    onClose();
  };
  const act = (fn: () => void) => () => {
    close();
    fn();
  };

  const confirmDelete = (m: Message) =>
    Alert.alert('Delete message?', "This can't be undone.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            updateMessage(await deleteMessage(m.id));
          } catch (err) {
            Alert.alert('Message not deleted', getErrorMessage(err, 'Please try again.'));
          }
        },
      },
    ]);

  const row = (Icon: LucideIcon, label: string, onPress: () => void, destructive = false) => (
    <Pressable onPress={onPress} className="min-h-[48px] flex-row items-center gap-3 rounded-lg px-2 active:bg-muted" accessibilityRole="button">
      <Icon size={20} color={destructive ? colors.destructive : colors.foreground} />
      <Text className={cn(destructive && 'text-destructive')}>{label}</Text>
    </Pressable>
  );

  return (
    <Sheet visible title={TITLES[mode] ?? senderName(message)} onClose={close}>
      {mode === 'edit' ? (
        <EditMessageForm message={message} onDone={close} />
      ) : mode === 'forward' ? (
        <ForwardMessageForm message={message} onDone={close} />
      ) : mode === 'emoji' ? (
        <View style={{ height: height * 0.55 }}>
          <EmojiKeyboard
            onEmojiSelected={e => act(() => onReact(message, e.emoji))()}
            enableSearchBar
            enableRecentlyUsed
            categoryPosition="bottom"
            styles={{ container: { borderRadius: 0, shadowOpacity: 0, elevation: 0 } }}
            theme={{
              container: colors.background,
              header: colors.mutedForeground,
              knob: colors.border,
              skinTonesContainer: colors.muted,
              category: {
                icon: colors.mutedForeground,
                iconActive: colors.accentForeground,
                container: colors.muted,
                containerActive: colors.accent,
              },
              search: {
                background: colors.muted,
                text: colors.foreground,
                placeholder: colors.subtle,
                icon: colors.mutedForeground,
              },
              emoji: { selected: colors.accent },
            }}
          />
        </View>
      ) : (
        <>
          {!!message.content && (
            <Text className="-mt-2 text-sm text-muted-foreground" numberOfLines={2}>
              {message.content}
            </Text>
          )}
          <View className="flex-row justify-between">
            {QUICK_REACTIONS.map(emoji => (
              <Pressable
                key={emoji}
                onPress={act(() => onReact(message, emoji))}
                className="h-11 w-11 items-center justify-center rounded-full bg-muted active:bg-border"
                accessibilityLabel={`React with ${emoji}`}
              >
                <Text className="text-2xl">{emoji}</Text>
              </Pressable>
            ))}
            <Pressable
              onPress={() => setMode('emoji')}
              className="h-11 w-11 items-center justify-center rounded-full bg-muted active:bg-border"
              accessibilityRole="button"
              accessibilityLabel="More reactions"
            >
              <SmilePlus size={22} color={colors.foreground} />
            </Pressable>
          </View>
          <View>
            {onReplyInThread && row(MessageSquareText, 'Reply in thread', act(() => onReplyInThread(message)))}
            {!!message.content && row(Copy, 'Copy text', act(() => Clipboard.setString(message.content)))}
            {!fromAnonymous && row(Forward, 'Forward message', () => setMode('forward'))}
            {canEdit && row(Pencil, 'Edit message', () => setMode('edit'))}
            {canDelete && row(Trash2, 'Delete message', act(() => confirmDelete(message)), true)}
          </View>
        </>
      )}
    </Sheet>
  );
}
