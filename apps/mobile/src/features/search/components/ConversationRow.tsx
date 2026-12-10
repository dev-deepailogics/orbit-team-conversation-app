import { memo } from 'react';
import { Pressable, View } from 'react-native';
import { Hash, Lock, VenetianMask } from '@/components/icons';
import type { Channel } from '@orbit/types';
import { Avatar } from '@/components/Avatar';
import { PresenceDot } from '@/features/availability/components/PresenceAvatar';
import { useAvailabilityStore } from '@/features/availability/store';
import { channelLabel, dmAvatarUrl, dmPeerId, isDirect } from '@/features/workspaces/utils';
import { useTheme } from '@/lib/theme';
import { Highlight } from './Highlight';

interface Props {
  channel: Channel;
  myId: string | undefined;
  // Bolds the matched part of the name while typing.
  term?: string;
  onPress: (channel: Channel) => void;
}

// A person (DM) or channel in the search lists: big avatar / icon tile, name, presence dot.
export const ConversationRow = memo(function ConversationRowView({ channel, myId, term = '', onPress }: Props) {
  const { colors } = useTheme();
  const label = channelLabel(channel, myId);
  const peerId = dmPeerId(channel, myId);
  const presence = useAvailabilityStore(s => (peerId ? (s.team[peerId] ?? 'off') : undefined));
  const Icon = channel.isAnonymous ? VenetianMask : channel.type === 'PRIVATE' ? Lock : Hash;

  return (
    <Pressable
      onPress={() => onPress(channel)}
      className="min-h-[56px] flex-row items-center gap-4 px-4 py-2 active:bg-muted"
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {isDirect(channel) ? (
        <View>
          <Avatar name={label} url={dmAvatarUrl(channel, myId)} className="h-10 w-10" />
          {presence && <PresenceDot presence={presence} className="absolute -bottom-1 -right-1 h-3.5 w-3.5 border-2 border-background" />}
        </View>
      ) : (
        <View className="h-10 w-10 items-center justify-center rounded-lg bg-muted">
          <Icon size={20} color={colors.mutedForeground} />
        </View>
      )}
      <Highlight text={label} term={term} className="flex-1 text-lg" numberOfLines={1} />
    </Pressable>
  );
});
