import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { RotateCcw, SendHorizontal, Square, Trash2 } from '@/components/icons';
import { Text } from '@/components/ui/text';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { useVoiceRecorder, type VoiceClip } from '../hooks/useVoiceRecorder';
import { formatDuration, MIN_BAR, VOICE_LIMITS } from '../voice';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';

interface Props {
  // Uploads and sends the clip; resolve true when sent (the recording is then deleted), false to keep it for a retry.
  onSend: (clip: VoiceClip) => Promise<boolean>;
  onClose: () => void;
}

const NEAR_LIMIT_MS = VOICE_LIMITS.maxDurationMs - 30_000;

/** Takes the composer's place while open: records at once, then previews the clip before it's sent. */
export function VoiceRecorderBar({ onSend, onClose }: Props) {
  const { colors } = useTheme();
  const { phase, elapsedMs, live, clip, error, start, stop, discard } =
    useVoiceRecorder();
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  // Send pressed while still recording: send as soon as the clip is ready.
  const sendWhenReady = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    start();
    return () => {
      mounted.current = false;
    };
    // Starts once per opening; the recorder cleans itself up on unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async (c: VoiceClip) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    const sent = await onSend(c);
    sendingRef.current = false;
    if (!mounted.current) return;
    setSending(false);
    if (sent) {
      discard();
      onClose();
    }
  };

  useEffect(() => {
    if (phase === 'error') sendWhenReady.current = false;
    if (sendWhenReady.current && phase === 'recorded' && clip) {
      sendWhenReady.current = false;
      send(clip);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, clip]);

  const onSendPress = () => {
    if (phase === 'recording') {
      sendWhenReady.current = true;
      stop();
    } else if (phase === 'recorded' && clip) send(clip);
  };

  const close = () => {
    discard();
    onClose();
  };

  const canSend =
    (phase === 'recording' || (phase === 'recorded' && !!clip)) && !sending;
  const busy = sending || phase === 'stopping';

  return (
    <View className="min-h-[56px] flex-row items-center gap-2 px-2 py-2">
      <Pressable
        onPress={close}
        disabled={sending}
        hitSlop={6}
        className="h-9 w-9 items-center justify-center rounded-lg active:bg-muted"
        accessibilityRole="button"
        accessibilityLabel="Discard voice message"
      >
        <Trash2
          size={19}
          color={sending ? colors.subtle : colors.mutedForeground}
        />
      </Pressable>

      <View className="flex-1" accessibilityLiveRegion="polite">
        {phase === 'starting' && (
          <View className="flex-row items-center gap-2">
            <ActivityIndicator size="small" color={colors.mutedForeground} />
            <Text className="text-sm text-muted-foreground">
              Waiting for microphone…
            </Text>
          </View>
        )}

        {(phase === 'recording' || phase === 'stopping') && (
          <View className="flex-row items-center gap-2">
            <View className="h-2.5 w-2.5 rounded-full bg-destructive" />
            <Text
              className={cn(
                'w-10 text-sm',
                elapsedMs >= NEAR_LIMIT_MS
                  ? 'text-destructive'
                  : 'text-foreground',
              )}
              accessibilityLabel={`Recording, ${formatDuration(elapsedMs)}`}
            >
              {formatDuration(elapsedMs)}
            </Text>
            <View className="h-7 flex-1 flex-row items-center justify-end gap-px overflow-hidden">
              {live.map((level, i) => (
                <View
                  key={i}
                  className="w-[3px] rounded-full bg-destructive"
                  style={{ height: `${Math.max(MIN_BAR, level * 100)}%` }}
                />
              ))}
            </View>
            <Pressable
              onPress={stop}
              disabled={phase !== 'recording'}
              hitSlop={6}
              className="h-9 w-9 items-center justify-center rounded-full border border-border active:bg-muted"
              accessibilityRole="button"
              accessibilityLabel="Stop recording"
            >
              <Square
                size={14}
                color={colors.destructive}
                fill={colors.destructive}
              />
            </Pressable>
          </View>
        )}

        {phase === 'recorded' && clip && (
          <VoiceMessagePlayer
            uri={clip.uri}
            durationMs={clip.durationMs}
            waveform={clip.waveform}
          />
        )}

        {phase === 'error' && (
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 text-sm text-destructive" numberOfLines={3}>
              {error}
            </Text>
            <Pressable
              onPress={start}
              hitSlop={6}
              className="h-9 w-9 items-center justify-center rounded-lg active:bg-muted"
              accessibilityRole="button"
              accessibilityLabel="Try recording again"
            >
              <RotateCcw size={18} color={colors.mutedForeground} />
            </Pressable>
          </View>
        )}
      </View>

      <Pressable
        onPress={onSendPress}
        disabled={!canSend || busy}
        hitSlop={6}
        className={cn(
          'h-9 w-9 items-center justify-center rounded-lg',
          canSend && 'bg-primary active:bg-primary/90',
        )}
        accessibilityRole="button"
        accessibilityLabel="Send voice message"
        accessibilityState={{ disabled: !canSend || busy, busy }}
      >
        {busy ? (
          <ActivityIndicator
            size="small"
            color={canSend ? colors.primaryForeground : colors.mutedForeground}
          />
        ) : (
          <SendHorizontal
            size={18}
            strokeWidth={2.25}
            color={canSend ? colors.primaryForeground : colors.subtle}
          />
        )}
      </Pressable>
    </View>
  );
}
