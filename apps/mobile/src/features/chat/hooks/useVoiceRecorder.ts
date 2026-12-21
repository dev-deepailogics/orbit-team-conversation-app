import { useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { fs } from 'react-native-blob-util';
import { createSound } from 'react-native-nitro-sound';
import { useCallStore } from '@/features/calls/store';
import { dbToLevel, toWaveform, VOICE_LIMITS } from '../voice';

export type RecorderPhase =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'stopping'
  | 'recorded'
  | 'error';

// A finished recording on disk (file:// URI), ready to upload. Deleted when the recorder is discarded or unmounted.
export interface VoiceClip {
  uri: string;
  durationMs: number;
  waveform: number[];
}

const LIVE_BARS = 32;

// Recordings live in the app's own files; nothing else needs them once sent or thrown away.
function deleteFile(uri: string | null | undefined) {
  if (!uri?.startsWith('file://')) return; // also skips "recorder already stopped"
  fs.unlink(decodeURIComponent(uri.slice('file://'.length))).catch(() => {});
}

function describeError(err: unknown): string {
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  if (msg.includes('permission'))
    return 'Microphone access is off. Allow it for Orbit in Settings, then try again.';
  if (msg.includes('in use'))
    return 'Your microphone is being used by another app. Close it and try again.';
  return 'Couldn’t start recording. Please try again.';
}

/**
 * Records one voice clip (AAC/m4a on both platforms). Same states as the web recorder: idle -> starting -> recording ->
 * stopping -> recorded (or error), and back to idle with discard(). A `session` counter makes callbacks from an
 * older recording (a permission prompt answered late, a stop that lands after discard) do nothing.
 */
export function useVoiceRecorder() {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [live, setLive] = useState<number[]>([]);
  const [clip, setClip] = useState<VoiceClip | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sound = useRef<ReturnType<typeof createSound> | null>(null);
  const phaseRef = useRef<RecorderPhase>('idle');
  const session = useRef(0);
  const mounted = useRef(true);
  const levels = useRef<number[]>([]);
  const elapsed = useRef(0);
  const clipUri = useRef<string | null>(null);

  const getSound = () => (sound.current ??= createSound());

  const move = (next: RecorderPhase) => {
    phaseRef.current = next;
    if (mounted.current) setPhase(next);
  };

  const fail = (message: string) => {
    if (mounted.current) setError(message);
    move('error');
  };

  // Ends the recording; the clip appears (phase `recorded`) once the file is closed.
  const stop = () => {
    if (phaseRef.current !== 'recording') return;
    const token = session.current;
    const durationMs = Math.min(elapsed.current, VOICE_LIMITS.maxDurationMs);
    const s = getSound();
    s.removeRecordBackListener();
    move('stopping');
    s.stopRecorder().then(
      uri => {
        if (token !== session.current) return deleteFile(uri); // discarded while stopping
        if (durationMs < VOICE_LIMITS.minDurationMs) {
          deleteFile(uri);
          return fail('That was too short. Hold on a little longer.');
        }
        clipUri.current = uri;
        if (mounted.current)
          setClip({ uri, durationMs, waveform: toWaveform(levels.current) });
        move('recorded');
      },
      () =>
        token === session.current &&
        fail('Recording stopped unexpectedly. Please try again.'),
    );
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;

  const start = async () => {
    if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') return;
    // Recording would take the microphone (and, on iOS, the audio session) from the call.
    if (useCallStore.getState().call)
      return fail('You can’t record a voice message during a call.');
    const token = ++session.current;
    levels.current = [];
    elapsed.current = 0;
    setError(null);
    setClip(null);
    setElapsedMs(0);
    setLive([]);
    move('starting');

    // iOS asks inside startRecorder; Android needs the runtime permission first.
    if (Platform.OS === 'android') {
      const res = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      );
      if (token !== session.current) return;
      if (res !== PermissionsAndroid.RESULTS.GRANTED)
        return fail(describeError('permission'));
    }

    const s = getSound();
    s.setSubscriptionDuration(0.06);
    s.addRecordBackListener(e => {
      if (token !== session.current || phaseRef.current !== 'recording') return;
      const level = dbToLevel(e.currentMetering);
      levels.current.push(level);
      elapsed.current = e.currentPosition;
      if (mounted.current) {
        setElapsedMs(e.currentPosition);
        setLive(prev =>
          prev.length >= LIVE_BARS
            ? [...prev.slice(1), level]
            : [...prev, level],
        );
      }
      if (e.currentPosition >= VOICE_LIMITS.maxDurationMs) stopRef.current();
    });
    try {
      // 'low' = 22 kHz mono AAC: plenty for speech, ~0.5 MB a minute.
      await s.startRecorder(
        undefined,
        { AudioQuality: 'low', AudioChannels: 1 },
        true,
      );
      if (token !== session.current) return; // discard() already stopped it and deletes the file
      move('recording');
    } catch (err) {
      if (token === session.current) {
        s.removeRecordBackListener();
        fail(describeError(err));
      }
    }
  };

  // Throws the recording (or the finished clip) away and returns to idle. Also used after a successful send.
  const discard = () => {
    session.current++;
    const s = sound.current;
    s?.removeRecordBackListener();
    const active =
      phaseRef.current === 'starting' ||
      phaseRef.current === 'recording' ||
      phaseRef.current === 'stopping';
    // stopRecorder is idempotent, and on a start still pending it cancels it.
    if (active && s) s.stopRecorder().then(deleteFile, () => {});
    deleteFile(clipUri.current);
    clipUri.current = null;
    if (mounted.current) {
      setClip(null);
      setError(null);
      setElapsedMs(0);
      setLive([]);
    }
    move('idle');
  };
  const discardRef = useRef(discard);
  discardRef.current = discard;

  useEffect(() => {
    mounted.current = true;
    // Backgrounded mid-recording (lock screen, app switch): the OS cuts the mic off, so keep what was said so far.
    // Not on 'inactive': iOS goes inactive for Control Center and system prompts too.
    const sub = AppState.addEventListener(
      'change',
      next => next === 'background' && stopRef.current(),
    );
    return () => {
      sub.remove();
      mounted.current = false;
      discardRef.current();
      // StrictMode remounts after this cleanup: the second mount must be able to start.
      phaseRef.current = 'idle';
    };
  }, []);

  return { phase, elapsedMs, live, clip, error, start, stop, discard };
}
