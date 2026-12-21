import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import {
  GestureDetector,
  useExclusiveGestures,
  usePanGesture,
  useTapGesture,
} from 'react-native-gesture-handler';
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
  // Played to the end: rewound on the next play, not in onEnd. A seek keeps the player's paused state from when it was
  // called, and in onEnd `paused` hasn't reached the native player yet, so rewinding there started it again (a loop).
  const ended = useRef(false);
  const retried = useRef(false);
  const bars = useMemo(() => safeWaveform(waveform), [waveform]);
  const totalMs = durationMs > 0 ? durationMs : loadedMs;
  // Where the finger is while dragging the slider (null otherwise): the bars, thumb and time follow it.
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const shownPositionMs = scrubMs ?? positionMs;
  const progress = totalMs > 0 ? Math.min(1, shownPositionMs / totalMs) : 0;

  const pause = useCallback(() => setPlaying(false), []);
  useEffect(() => () => release(id), [id]);

  const play = () => {
    claim(id, pause);
    setStarted(true);
    if (!loaded.current) setBuffering(true);
    else if (ended.current) video.current?.seek(0); // still paused here, so it stays paused until `paused` flips
    ended.current = false;
    setPlaying(true);
  };

  const toggle = () => {
    if (playing) {
      setPlaying(false);
      release(id);
    } else play();
  };

  // `andPlay`: a tap on the waveform plays from there; screen-reader steps only move the position.
  const seekTo = (ms: number, andPlay = false) => {
    const target = Math.max(0, Math.min(totalMs || ms, ms));
    setPositionMs(target);
    if (loaded.current) {
      ended.current = false;
      // Sent while still paused, so the player stays paused until `paused` flips (see `ended`).
      video.current?.seek(target / 1000);
      if (andPlay && !playing) play();
    } else {
      pendingSeekMs.current = target; // applied in onLoad
      if (andPlay) play();
    }
  };

  const msAt = (x: number) =>
    width > 0 && totalMs > 0 ? Math.max(0, Math.min(1, x / width)) * totalMs : 0;
  // Gesture callbacks read the latest render's values through this, whatever the hooks kept from earlier renders.
  const latest = useRef({ msAt, seekTo });
  latest.current = { msAt, seekTo };

  const canSeek = playable && !failed && totalMs > 0;
  // WhatsApp-style slider: drag anywhere on the waveform (or its thumb) and playback continues from where you let go.
  // Horizontal only, so a vertical swipe still scrolls the message list.
  const pan = usePanGesture({
    enabled: canSeek,
    runOnJS: true,
    maxPointers: 1,
    activeOffsetX: [-6, 6],
    failOffsetY: [-12, 12],
    onActivate: e => setScrubMs(latest.current.msAt(e.x)),
    onUpdate: e => setScrubMs(latest.current.msAt(e.x)),
    onDeactivate: e => {
      if (!e.canceled) latest.current.seekTo(latest.current.msAt(e.x), true);
    },
    onFinalize: () => setScrubMs(null),
  });
  // A tap (no drag) plays from that point.
  const tap = useTapGesture({
    enabled: canSeek,
    runOnJS: true,
    onActivate: e => latest.current.seekTo(latest.current.msAt(e.x), true),
  });
  const waveGesture = useExclusiveGestures(pan, tap);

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
  const shownMs =
    scrubMs !== null || started || positionMs > 0 ? shownPositionMs : totalMs;
  const thumbSize = scrubMs !== null ? 18 : 13; // grows under the finger, like WhatsApp's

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
        <GestureDetector gesture={waveGesture}>
          <View
            onLayout={e => setWidth(e.nativeEvent.layout.width)}
            className="h-9 justify-center"
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="Voice message position"
            accessibilityValue={{
              text: `${formatDuration(shownPositionMs)} of ${formatDuration(totalMs)}`,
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
            <View
              pointerEvents="none"
              className="h-8 flex-row items-center gap-px"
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
            {canSeek && width > 0 && (
              <View
                pointerEvents="none"
                className="absolute rounded-full bg-link"
                style={{
                  width: thumbSize,
                  height: thumbSize,
                  left: progress * width - thumbSize / 2,
                }}
              />
            )}
          </View>
        </GestureDetector>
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
          onProgress={e => !ended.current && setPositionMs(e.currentTime * 1000)}
          onEnd={() => {
            ended.current = true;
            setPlaying(false);
            setPositionMs(0);
            release(id);
          }}
          onError={onError}
        />
      )}
    </View>
  );
}
