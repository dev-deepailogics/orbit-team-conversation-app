import { View } from 'react-native';
import { Avatar } from '@/components/Avatar';
import { cn } from '@/lib/utils';
import { useAvailabilityStore } from '../store';
import { useAuthStore } from '@/features/auth/store';
import type { Presence } from '../utils';

const DOT: Record<Presence, string> = {
  working: 'bg-success',
  break: 'bg-warning',
  off: 'bg-subtle',
};

export function PresenceDot({ presence, className }: { presence: Presence; className?: string }) {
  return <View className={cn('h-2.5 w-2.5 rounded-full', DOT[presence], className)} />;
}

// Another person's "in Orbit right now" dot (any device), like web's DM list. Check-in status is shown as text.
export function OnlineDot({ userId, className }: { userId: string; className?: string }) {
  const online = useAvailabilityStore(s => !!s.online[userId]);
  return <View className={cn('h-2.5 w-2.5 rounded-full', online ? 'bg-success' : 'bg-subtle', className)} />;
}

// The signed-in user's avatar with their online dot (check-in status is the text under More). `ringClassName` matches the surface behind it.
export function PresenceAvatar({
  name,
  url,
  className,
  ringClassName = 'border-background',
}: {
  name: string;
  url?: string | null;
  className?: string;
  ringClassName?: string;
}) {
  const myId = useAuthStore(s => s.user?.id);
  return (
    <View>
      <Avatar name={name} url={url} className={className} />
      <OnlineDot
        userId={myId ?? ''}
        className={cn('absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 border-[2.5px]', ringClassName)}
      />
    </View>
  );
}
