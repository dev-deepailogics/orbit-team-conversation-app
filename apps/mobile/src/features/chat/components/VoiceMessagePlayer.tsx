import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Pressable,
  View,
  type GestureResponderEvent,
} from 'react-native';
import Video, { type VideoRef } from 'react-native-video';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Pause, Play, TriangleAlert } from '@/components/icons';
import { Text } from '@/components/ui/text';
import { getAuthToken, refreshAuthToken } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { formatDuration, safeWaveform } from '../voice';

// Only one voice message plays at a time: starting one pauses whichever was playing (another message, a thread, the
// recorder's preview).
let active: { id: string; pause: () => void } | null = null;
const claim = (id: string, pause: () => void) => {
  if (active && active.id !== id) active.pause();
  active = { id, pause };
};
const release = (id: string) => {
  if (active?.id === id) active = null;
};

// The speed the listener last picked, kept on this device (like the web's).
const RATES = [1, 1.5, 2];
const RATE_KEY = 'orbit.voice.rate';
let savedRate = 1;
AsyncStorage.getItem(RATE_KEY)
  .then(v => {
    if (RATES.includes(Number(v))) savedRate = Number(v);
  })
  .catch(() => {});

const HIDDEN = { width: 0, height: 0 };
const SEEK_STEP_MS = 5000;

interface Props {
  // Absolute URL of the clip: the server file (authed) or the recorder's local file:// preview.
  uri: string;
  authed?: boolean;
  // Length recorded by the sender: recorded files often report none until fully read.
  durationMs: number;
  waveform?: number[];
  // False when this device can't decode the file (WebM on iOS): shown, but not playable.
  playable?: boolean;
  trailing?: ReactNode;
}

/** A voice message: play/pause, a waveform that doubles as a seek bar, time, and playback speed. */
export function VoiceMessagePlayer({
  uri,
  authed,
  durationMs,
  waveform,
  playable = true,
  trailing,
}: Props) {
  const { colors } = useTheme();
  const id = useId();
  const video = useRef<VideoRef>(null);
  // The player is only mounted once play is first pressed, so nothing downloads before that.
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [failed, setFailed] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [loadedMs, setLoadedMs] = useState(0);
  const [rate, setRate] = useState(savedRate);
  const [token, setToken] = useState(getAuthToken);
  const [width, setWidth] = useState(0);
  const loaded = useRef(false);
  const pendingSeekMs = useRef<number | null>(null);
  const retried = useRef(false);
  const bars = useMemo(() => safeWaveform(waveform), [waveform]);
  const totalMs = durationMs > 0 ? durationMs : loadedMs;
  const progress = totalMs > 0 ? Math.min(1, positionMs / totalMs) : 0;

  const pause = useCallback(() => setPlaying(false), []);
  useEffect(() => () => release(id), [id]);

  const play = () => {
    claim(id, pause);
    setStarted(true);
    if (!loaded.current) setBuffering(true);
    setPlaying(true);
  };

  const toggle = () => {
    if (playing) {
      setPlaying(false);
      release(id);
    } else play();
  };

  const seekTo = (ms: number) => {
    const target = Math.max(0, Math.min(totalMs || ms, ms));
    setPositionMs(target);
    if (loaded.current) video.current?.seek(target / 1000);
    else {
      pendingSeekMs.current = target;
      play(); // a tap on the waveform of an unplayed clip starts it there
    }
  };

  const onWavePress = (e: GestureResponderEvent) => {
    if (width > 0 && totalMs > 0)
      seekTo((e.nativeEvent.locationX / width) * totalMs);
  };

  const cycleRate = () => {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    setRate(next);
    savedRate = next;
    AsyncStorage.setItem(RATE_KEY, String(next)).catch(() => {});
  };

  const onError = () => {
    // Most likely an expired access token: renew it once (a new header reloads the clip), then give up.
    if (authed && !retried.current) {
      retried.current = true;
      loaded.current = false;
      refreshAuthToken()
        .then(t => (t ? setToken(t) : setFailed(true)))
        .catch(() => setFailed(true));
      return;
    }
    setFailed(true);
    setPlaying(false);
    setBuffering(false);
    release(id);
  };

  const unavailable = !playable || failed;
  const shownMs = started || positionMs > 0 ? positionMs : totalMs;

  return (
    <View className="flex-row items-center gap-2">
      <Pressable
        onPress={toggle}
        disabled={unavailable}
        hitSlop={6}
        className={cn(
          'h-9 w-9 items-center justify-center rounded-full',
          unavailable ? 'bg-muted' : 'bg-primary active:bg-primary/90',
        )}
        accessibilityRole="button"
        accessibilityLabel={
          playing ? 'Pause voice message' : 'Play voice message'
        }
        accessibilityState={{ disabled: unavailable }}
      >
        {unavailable ? (
          <TriangleAlert size={16} color={colors.mutedForeground} />
        ) : buffering && playing ? (
          <ActivityIndicator size="small" color={colors.primaryForeground} />
        ) : playing ? (
          <Pause
            size={16}
            color={colors.primaryForeground}
            fill={colors.primaryForeground}
          />
        ) : (
          <Play
            size={16}
            color={colors.primaryForeground}
            fill={colors.primaryForeground}
          />
        )}
      </Pressable>

      <View className="flex-1">
        <Pressable
          onPress={onWavePress}
          disabled={unavailable}
          onLayout={e => setWidth(e.nativeEvent.layout.width)}
          className="h-8 justify-center"
          accessibilityRole="adjustable"
          accessibilityLabel="Voice message position"
          accessibilityValue={{
            text: `${formatDuration(positionMs)} of ${formatDuration(totalMs)}`,
          }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={e =>
            seekTo(
              positionMs +
                (e.nativeEvent.actionName === 'increment'
                  ? SEEK_STEP_MS
                  : -SEEK_STEP_MS),
            )
          }
        >
          {/* Bars ignore touches so locationX is measured from the waveform's left edge, not a bar's. */}
          <View
            pointerEvents="none"
            className="h-full flex-row items-center gap-px"
          >
            {bars.map((h, i) => (
              <View
                key={i}
                className={cn(
                  'flex-1 rounded-full',
                  (i + 0.5) / bars.length <= progress
                    ? 'bg-link'
                    : 'bg-muted-foreground/40',
                )}
                style={{ height: `${h}%` }}
              />
            ))}
          </View>
        </Pressable>
        {unavailable && (
          <Text className="text-2xs text-muted-foreground" numberOfLines={1}>
            {failed
              ? "Couldn't play this voice message."
              : "Can't play this format here. Download it to listen."}
          </Text>
        )}
      </View>

      <Text className="w-10 text-right text-xs text-muted-foreground">
        {formatDuration(shownMs)}
      </Text>
      {!unavailable && (
        <Pressable
          onPress={cycleRate}
          hitSlop={8}
          className="h-6 min-w-[34px] items-center justify-center rounded-full bg-muted px-1.5"
          accessibilityRole="button"
          accessibilityLabel={`Playback speed ${rate} times`}
        >
          <Text className="text-2xs font-bold text-muted-foreground">
            {rate}×
          </Text>
        </Pressable>
      )}
      {trailing}

      {started && !unavailable && (
        <Video
          ref={video}
          source={{
            uri,
            headers:
              authed && token
                ? { Authorization: `Bearer ${token}` }
                : undefined,
          }}
          style={HIDDEN}
          paused={!playing}
          rate={rate}
          progressUpdateInterval={100}
          ignoreSilentSwitch="ignore"
          onLoad={e => {
            loaded.current = true;
            setBuffering(false);
            if (Number.isFinite(e.duration) && e.duration > 0)
              setLoadedMs(e.duration * 1000);
            if (pendingSeekMs.current !== null) {
              video.current?.seek(pendingSeekMs.current / 1000);
              pendingSeekMs.current = null;
            }
          }}
          onBuffer={e => setBuffering(e.isBuffering)}
          onProgress={e => setPositionMs(e.currentTime * 1000)}
          onEnd={() => {
            setPlaying(false);
            setPositionMs(0);
            video.current?.seek(0);
            release(id);
          }}
          onError={onError}
        />
      )}
    </View>
  );
}
