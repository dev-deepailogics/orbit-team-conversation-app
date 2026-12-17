'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { VOICE_MESSAGE_LIMITS } from '@orbit/types';
import { baseMimeType, pickRecorderMimeType, rmsLevel, toWaveform, voiceFileName } from './voice';

export type RecorderPhase = 'idle' | 'starting' | 'recording' | 'stopping' | 'recorded' | 'error';

/** A finished recording, ready to send. `previewUrl` is a local blob URL, freed when the recorder is discarded or closed. */
export interface VoiceClip {
  file: File;
  durationMs: number;
  waveform: number[];
  previewUrl: string;
}

/** Whether this browser can record at all (needs a secure page, a microphone API and MediaRecorder). */
export function isVoiceRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined'
  );
}

function describeMicError(err: unknown): string {
  switch ((err as DOMException | undefined)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microphone access is blocked. Allow it in your browser’s site settings, then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found. Plug one in and try again.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Your microphone is being used by another app. Close it and try again.';
    default:
      return 'Couldn’t start recording. Please try again.';
  }
}

const SAMPLE_EVERY_MS = 60;
const LIVE_BARS = 40;

/**
 * Records one voice clip. State machine: idle -> starting -> recording -> stopping -> recorded (or error), and back to
 * idle with discard(). Everything it opens (microphone, audio analysis, timers, preview URL) is released on every way
 * out: stop, discard, error and unmount, so the browser's "recording" indicator never lingers.
 */
export function useVoiceRecorder() {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [live, setLive] = useState<number[]>([]);
  const [clip, setClip] = useState<VoiceClip | null>(null);
  const [error, setError] = useState<string | null>(null);

  const phaseRef = useRef<RecorderPhase>('idle');
  const session = useRef(0); // bumped by every start and discard: results of an older session are ignored
  const mounted = useRef(true);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const levelsRef = useRef<number[]>([]);
  const startedAtRef = useRef(0);
  const durationRef = useRef(0);
  const clipUrlRef = useRef<string | null>(null);

  const move = useCallback((next: RecorderPhase) => {
    phaseRef.current = next;
    if (mounted.current) setPhase(next);
  }, []);

  /** Releases the microphone, the audio analysis and the timer. Safe to call any number of times. */
  const release = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    analyserRef.current = null;
    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
  }, []);

  const freeClipUrl = useCallback(() => {
    if (clipUrlRef.current) URL.revokeObjectURL(clipUrlRef.current);
    clipUrlRef.current = null;
  }, []);

  /** Detaches a recorder's handlers and stops it, so a late `stop` event can't turn an error back into a clip. */
  const silence = useCallback((rec: MediaRecorder | null) => {
    if (!rec) return;
    rec.ondataavailable = null;
    rec.onstop = null;
    rec.onerror = null;
    try {
      if (rec.state !== 'inactive') rec.stop();
    } catch {
      // already stopped
    }
  }, []);

  const fail = useCallback(
    (message: string) => {
      silence(recorderRef.current);
      release();
      recorderRef.current = null;
      chunksRef.current = [];
      if (mounted.current) setError(message);
      move('error');
    },
    [move, release, silence],
  );

  const finalize = useCallback(
    (token: number, recordedType: string) => {
      release();
      recorderRef.current = null;
      if (token !== session.current) return; // discarded while stopping
      const parts = chunksRef.current;
      chunksRef.current = [];
      const type = baseMimeType(parts[0]?.type || recordedType || 'audio/webm') || 'audio/webm';
      const blob = new Blob(parts, { type });
      const durationMs = Math.min(durationRef.current, VOICE_MESSAGE_LIMITS.maxDurationMs);
      if (blob.size === 0) return fail('Nothing was recorded. Check your microphone and try again.');
      if (durationMs < VOICE_MESSAGE_LIMITS.minDurationMs) return fail('That was too short. Hold on a little longer.');
      if (blob.size > VOICE_MESSAGE_LIMITS.maxBytes) return fail('That recording is too large to send.');
      const file = new File([blob], voiceFileName(new Date(), type), { type });
      freeClipUrl();
      clipUrlRef.current = URL.createObjectURL(file);
      if (mounted.current) {
        setClip({ file, durationMs, waveform: toWaveform(levelsRef.current), previewUrl: clipUrlRef.current });
      }
      move('recorded');
    },
    [fail, freeClipUrl, move, release],
  );

  /** Ends the recording; the clip appears (phase `recorded`) a moment later. */
  const stop = useCallback(() => {
    const rec = recorderRef.current;
    if (phaseRef.current !== 'recording' || !rec) return;
    durationRef.current = Math.round(performance.now() - startedAtRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    move('stopping');
    try {
      if (rec.state !== 'inactive') rec.stop(); // fires onstop -> finalize
      else fail('Recording stopped unexpectedly. Please try again.');
    } catch {
      fail('Recording stopped unexpectedly. Please try again.');
    }
  }, [fail, move]);

  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') return;
    if (!isVoiceRecordingSupported()) {
      setError('Voice messages aren’t supported in this browser.');
      move('error');
      return;
    }
    const token = ++session.current;
    setError(null);
    setClip(null);
    setElapsedMs(0);
    setLive([]);
    chunksRef.current = [];
    levelsRef.current = [];
    move('starting');

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      if (token === session.current) fail(describeMicError(err));
      return;
    }
    // Cancelled (or unmounted) while the browser's permission prompt was open: hand the microphone straight back.
    if (token !== session.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    streamRef.current = stream;

    try {
      const mimeType = pickRecorderMimeType((t) => MediaRecorder.isTypeSupported(t));
      let rec: MediaRecorder;
      try {
        rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_MESSAGE_LIMITS.bitsPerSecond });
      } catch {
        rec = new MediaRecorder(stream); // the browser rejected the options: use its defaults
      }
      recorderRef.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onerror = () => {
        if (token === session.current) fail('Recording failed. Please try again.');
      };
      rec.onstop = () => finalize(token, rec.mimeType || mimeType);

      // Loudness for the waveform. If audio analysis isn't available the clip still records, with a flat waveform.
      const AudioCtx: typeof AudioContext | undefined = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          ctxRef.current = ctx;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          ctx.createMediaStreamSource(stream).connect(analyser);
          analyserRef.current = analyser;
          void ctx.resume().catch(() => {});
        } catch {
          analyserRef.current = null;
        }
      }

      // The microphone being unplugged or revoked ends the track: keep what was recorded so far.
      stream.getAudioTracks()[0]?.addEventListener('ended', () => {
        if (token === session.current && phaseRef.current === 'recording') stop();
      });

      rec.start(1000);
      startedAtRef.current = performance.now();
      const buffer = new Uint8Array(analyserRef.current?.fftSize ?? 0);
      timerRef.current = setInterval(() => {
        if (token !== session.current) return;
        const elapsed = performance.now() - startedAtRef.current;
        if (analyserRef.current) {
          analyserRef.current.getByteTimeDomainData(buffer);
          const level = rmsLevel(buffer);
          levelsRef.current.push(level);
          setLive((prev) => (prev.length >= LIVE_BARS ? [...prev.slice(1), level] : [...prev, level]));
        } else {
          levelsRef.current.push(0);
        }
        setElapsedMs(elapsed);
        if (elapsed >= VOICE_MESSAGE_LIMITS.maxDurationMs) stop();
      }, SAMPLE_EVERY_MS);
      move('recording');
    } catch (err) {
      if (token === session.current) fail(describeMicError(err));
      else release();
    }
  }, [fail, finalize, move, release, stop]);

  /** Throws the recording (or the finished clip) away and returns to idle. */
  const discard = useCallback(() => {
    session.current++; // anything still in flight (permission prompt, onstop) now does nothing
    silence(recorderRef.current);
    recorderRef.current = null;
    release();
    chunksRef.current = [];
    levelsRef.current = [];
    freeClipUrl();
    if (mounted.current) {
      setClip(null);
      setError(null);
      setElapsedMs(0);
      setLive([]);
    }
    move('idle');
  }, [freeClipUrl, move, release, silence]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      session.current++;
      silence(recorderRef.current);
      recorderRef.current = null;
      release();
      freeClipUrl();
      // React's dev-mode remount runs this cleanup and then mounts again: the second mount must be able to start.
      phaseRef.current = 'idle';
    };
  }, [freeClipUrl, release, silence]);

  return { phase, elapsedMs, live, clip, error, start, stop, discard };
}
