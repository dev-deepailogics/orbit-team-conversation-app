import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Switch, View } from 'react-native';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Bell, BellOff, Bot, Headphones, Phone, UserPlus } from '@/components/icons';
import type { Message } from '@orbit/types';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TabButton } from '@/components/TabButton';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/features/auth/store';
import { useCallStore } from '@/features/calls/store';
import { useSettingsStore } from '@/features/settings/store';
import { markChannelRead } from '@/features/workspaces/services/workspaceApi';
import { useWorkspaceStore } from '@/features/workspaces/store';
import { channelLabel, channelPrefix, dmAvatarUrl, dmPeerId, isDirect, notificationPreferenceOf } from '@/features/workspaces/utils';
import { Avatar } from '@/components/Avatar';
import { OnlineDot } from '@/features/availability/components/PresenceAvatar';
import { useAvailabilityStore } from '@/features/availability/store';
import { peerStatusLabel } from '@/features/availability/utils';
import { getErrorMessage } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { EVENTS, getSocket } from '@/lib/socket';
import type { ScreenProps } from '@/navigation/types';
import { AddChannelMembersSheet } from '@/features/workspaces/components/AddChannelMembersSheet';
import { ChannelNotificationsSheet } from '@/features/workspaces/components/ChannelNotificationsSheet';
import { Composer } from '../components/Composer';
import { MessageActionsSheet } from '../components/MessageActionsSheet';
import { MessageItem } from '../components/MessageItem';
import { sendMessage, toggleReaction, type StagedAttachment } from '../services/chatApi';
import { useChatStore } from '../store';
import { mentionMembersOf } from '../mentions';
import { typingLabel } from '../utils';

export function ChannelScreen({ route, navigation }: ScreenProps<'Channel'>) {
  const { colors } = useTheme();
  const { channelId, messageId } = route.params;
  const me = useAuthStore(s => s.user);
  const channel = useWorkspaceStore(s => s.current?.channels.find(c => c.id === channelId));
  const clearUnread = useWorkspaceStore(s => s.clearUnread);
  const messages = useChatStore(s => s.messages);
  const from = useChatStore(s => s.from);
  const botsUnread = useChatStore(s => s.botsUnread);
  // Bot messages also listed in the Messages tab (a preference; also under More).
  const botsInMessages = useSettingsStore(s => s.botsInMessages);
  const setBotsInMessages = useSettingsStore(s => s.setBotsInMessages);
  const messagesTab = botsInMessages ? 'all' : 'people';
  const hasMore = useChatStore(s => s.hasMore);
  const isLoading = useChatStore(s => s.isLoading);
  const isLoadingOlder = useChatStore(s => s.isLoadingOlder);
  const error = useChatStore(s => s.error);
  const typing = useChatStore(s => s.typing);
  const openChannel = useChatStore(s => s.openChannel);
  const closeChannel = useChatStore(s => s.closeChannel);
  const loadOlder = useChatStore(s => s.loadOlder);
  const receiveMessage = useChatStore(s => s.receiveMessage);
  const setReactions = useChatStore(s => s.setReactions);
  const [actionTarget, setActionTarget] = useState<Message | null>(null);
  const [showAddPeople, setShowAddPeople] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const callLive = useCallStore(s => !!s.live[channelId]);
  const joiningCall = useCallStore(s => s.joining);
  const joinCall = useCallStore(s => s.join);
  // 1:1 DM: the other person's online dot and check-in status in the header (group DMs have no single peer).
  const peerId = channel ? dmPeerId(channel, me?.id) : undefined;
  const peerOnline = useAvailabilityStore(s => !!(peerId && s.online[peerId]));
  const peerPresence = useAvailabilityStore(s => (peerId && s.team[peerId]) || 'off');
  const peerBreak = useAvailabilityStore(s => (peerId ? s.breakReasons[peerId] : undefined));

  // People's messages (Messages tab) and bots' (Bots tab) are shown apart.
  useEffect(() => {
    openChannel(channelId, messageId, useSettingsStore.getState().botsInMessages ? 'all' : 'people');
    clearUnread(channelId);
    markChannelRead(channelId).catch(() => {});
    // Typing, reactions and thread replies are broadcast to the channel room only.
    getSocket()?.emit(EVENTS.JOIN_CHANNEL, channelId);
    return () => {
      getSocket()?.emit(EVENTS.LEAVE_CHANNEL, channelId);
      closeChannel(channelId);
      // Anything that arrived while it was open counts as read.
      markChannelRead(channelId).catch(() => {});
    };
  }, [channelId, messageId, openChannel, closeChannel, clearUnread]);

  // 'people' means the Messages tab, which also lists bot messages for someone who chose that.
  const showTab = (tab: 'people' | 'bots') => {
    const next = tab === 'bots' ? 'bots' : messagesTab;
    if (next !== from) openChannel(channelId, undefined, next);
  };

  // Bot messages switched into or out of the Messages tab: reload it if it's the tab showing.
  useEffect(() => {
    const s = useChatStore.getState();
    if (s.channelId === channelId && s.from && s.from !== 'bots' && s.from !== messagesTab) {
      openChannel(channelId, undefined, messagesTab);
    }
  }, [messagesTab, channelId, openChannel]);

  // Jump to `messageId` once its page is in, then tint it for a moment (Slack's search → message).
  const listRef = useRef<FlashListRef<Message>>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const jumpedTo = useRef<string | null>(null);
  // Cleared only on unmount: a message arriving mid-jump re-runs the effect below and mustn't cancel the jump.
  const jumpTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => jumpTimers.current.forEach(clearTimeout), []);
  useEffect(() => {
    // Read the store directly: on first render `messages` may still be another channel's.
    const s = useChatStore.getState();
    if (!messageId || jumpedTo.current === messageId || s.channelId !== channelId || s.isLoading) return;
    if (s.error) return; // the Retry button reloads; try again after that
    jumpedTo.current = messageId;
    const index = s.messages.findIndex(m => m.id === messageId);
    if (index === -1) {
      Alert.alert('Message not found', 'It may have been deleted, or it is too far back to jump to.');
      return;
    }
    setHighlightId(messageId);
    // Let the list lay out its first render before scrolling.
    jumpTimers.current.push(
      setTimeout(() => listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 }), 250),
      setTimeout(() => setHighlightId(null), 3000),
    );
  }, [messageId, channelId, messages, isLoading]);

  // Someone deleted the channel while it was open (channel:deleted removes it from the store).
  const existed = useRef(!!channel);
  useEffect(() => {
    if (channel) {
      existed.current = true;
    } else if (existed.current) {
      Alert.alert('Channel deleted', 'This channel was deleted.');
      navigation.goBack();
    }
  }, [channel, navigation]);

  const handleSend = async (text: string, attachments: StagedAttachment[]) => {
    try {
      const sent = await sendMessage(channelId, text, attachments);
      // What people post shows under Messages, so go there to see it arrive.
      if (useChatStore.getState().from === 'bots') showTab('people');
      receiveMessage(sent);
      return true;
    } catch (err) {
      Alert.alert('Message not sent', getErrorMessage(err, 'Please try again.'));
      return false;
    }
  };

  const handleTyping = (isTyping: boolean) =>
    getSocket()?.emit(
      isTyping ? EVENTS.TYPING_START : EVENTS.TYPING_STOP,
      isTyping ? { channelId, username: me?.displayName } : { channelId },
    );

  const handleReaction = useCallback(
    async (m: Message, emoji: string) => {
      try {
        setReactions(m.id, await toggleReaction(m.id, emoji));
      } catch (err) {
        Alert.alert('Reaction failed', getErrorMessage(err, 'Please try again.'));
      }
    },
    [setReactions],
  );

  const openThread = useCallback(
    (m: Message) => navigation.navigate('Thread', { channelId, messageId: m.id }),
    [navigation, channelId],
  );

  if (!channel) {
    return (
      <SafeAreaView className="flex-1 bg-background">
        <ScreenHeader title="Channel" onBack={navigation.goBack} />
        <Text className="p-6 text-center text-muted-foreground">This channel is no longer available.</Text>
      </SafeAreaView>
    );
  }

  const label = channelLabel(channel, me?.id);
  const direct = isDirect(channel);
  const title = direct ? label : `${channelPrefix(channel)} ${label}`;
  const memberCount = channel.members?.length ?? 0;
  // The bell shows muted when the open tab's setting is (a DM's Bots tab is its bot setting too)
  const notificationTab = from === 'bots' ? 'bots' : 'messages';
  const muted = notificationPreferenceOf(channel, me?.id, notificationTab) === 'MUTED';
  const typingText = typingLabel(Object.values(typing));
  const where = direct ? `in your conversation with ${label}` : `in ${channelPrefix(channel)}${label}`;

  return (
    <SafeAreaView className="flex-1 bg-background" edges={['top', 'bottom']}>
      <ScreenHeader
        title={title}
        subtitle={
          direct
            ? peerId && peerStatusLabel(peerOnline, peerPresence, peerBreak)
            : memberCount === 1
              ? '1 member'
              : `${memberCount} members`
        }
        onBack={navigation.goBack}
        leading={
          peerId && (
            <View>
              <Avatar name={label} url={dmAvatarUrl(channel, me?.id)} className="h-8 w-8" />
              <OnlineDot userId={peerId} className="absolute -bottom-0.5 -right-0.5 h-3 w-3 border-2 border-background" />
            </View>
          )
        }
        right={
          <>
            <Button
              variant="ghost"
              size="icon"
              onPress={() => setShowNotifications(true)}
              accessibilityLabel={muted ? 'Notifications (muted)' : 'Notifications'}
            >
              {muted ? <BellOff size={20} color={colors.mutedForeground} /> : <Bell size={20} color={colors.foreground} />}
            </Button>
            {!direct && (
              <Button variant="ghost" size="icon" onPress={() => setShowAddPeople(true)} accessibilityLabel="Add people">
                <UserPlus size={21} color={colors.foreground} />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className={callLive ? 'bg-success active:bg-success/90' : undefined}
              disabled={joiningCall}
              onPress={() => joinCall(channel)}
              accessibilityLabel={callLive ? 'Join call' : 'Start call'}
            >
              {callLive ? (
                <Headphones size={20} color={colors.successForeground} />
              ) : (
                <Phone size={20} color={colors.foreground} />
              )}
            </Button>
          </>
        }
      />
      <View className="flex-row border-b border-border px-4" accessibilityRole="tablist">
        <TabButton label="Messages" active={from !== 'bots'} onPress={() => showTab('people')} />
        <TabButton label="Bots" active={from === 'bots'} onPress={() => showTab('bots')} unread={botsUnread} />
      </View>
      {from === 'bots' && (
        <View className="flex-row items-center gap-3 border-b border-border bg-muted px-4 py-2">
          <Bot size={18} color={colors.mutedForeground} />
          <Text className="flex-1 text-sm">Also show bot messages in Messages</Text>
          <Switch
            value={botsInMessages}
            onValueChange={setBotsInMessages}
            trackColor={{ true: colors.primary, false: colors.border }}
            accessibilityLabel="Also show bot messages in Messages"
          />
        </View>
      )}
      {/* Android runs edge-to-edge (gradle.properties), where adjustResize no longer resizes the window. */}
      <KeyboardAvoidingView className="flex-1" behavior="padding">
        {isLoading && messages.length === 0 ? (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator color={colors.mutedForeground} />
          </View>
        ) : error && messages.length === 0 ? (
          <View className="flex-1 items-center justify-center gap-4 p-6">
            <Text className="text-center text-muted-foreground">{error}</Text>
            <Button variant="outline" onPress={() => openChannel(channelId, messageId, from)}>
              <Text>Retry</Text>
            </Button>
          </View>
        ) : (
          <FlashList
            ref={listRef}
            data={messages}
            extraData={highlightId}
            keyExtractor={m => m.id}
            renderItem={({ item, index }) => (
              <MessageItem
                message={item}
                prev={messages[index - 1]}
                myId={me?.id}
                onLongPress={setActionTarget}
                onToggleReaction={handleReaction}
                onOpenThread={openThread}
                highlighted={item.id === highlightId}
              />
            )}
            maintainVisibleContentPosition={{ startRenderingFromBottom: true, autoscrollToBottomThreshold: 0.2 }}
            onStartReached={loadOlder}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              isLoadingOlder ? (
                <ActivityIndicator color={colors.mutedForeground} className="py-4" />
              ) : !hasMore ? (
                <View className="gap-1.5 px-4 pb-3 pt-8">
                  <Text className="text-2xl font-black">{title}</Text>
                  <Text className="text-muted-foreground">
                    {from === 'bots'
                      ? messages.length
                        ? `These are the messages bots and integrations posted ${where}.`
                        : `No bot messages ${where} yet. What bots and integrations post here shows up in this tab.`
                      : direct
                        ? `This is the very beginning of your conversation with ${label}.`
                        : `This is the very beginning of the ${channelPrefix(channel)}${label} channel.${channel.topic ? ` ${channel.topic}` : ''}`}
                  </Text>
                </View>
              ) : null
            }
          />
        )}
        <Text className="h-5 px-4 text-xs text-muted-foreground" numberOfLines={1}>
          {typingText}
        </Text>
        <Composer
          channelId={channelId}
          placeholder={direct ? `Message ${label}` : `Message ${channelPrefix(channel)}${label}`}
          onSend={handleSend}
          onTyping={handleTyping}
          mentionMembers={mentionMembersOf(channel)}
          channelMention={!direct}
          // Not in anonymous channels: a voice gives you away.
          voice={!!channel && !channel.isAnonymous}
        />
      </KeyboardAvoidingView>

      <ChannelNotificationsSheet
        visible={showNotifications}
        channel={channel}
        tab={notificationTab}
        onClose={() => setShowNotifications(false)}
      />
      {!direct && (
        <AddChannelMembersSheet visible={showAddPeople} channel={channel} onClose={() => setShowAddPeople(false)} />
      )}
      <MessageActionsSheet
        message={actionTarget}
        onClose={() => setActionTarget(null)}
        onReact={handleReaction}
        onReplyInThread={openThread}
      />
    </SafeAreaView>
  );
}
