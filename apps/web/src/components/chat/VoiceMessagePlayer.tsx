'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Pause, Play, RotateCcw } from '@/components/ui/icons';
import { api } from '@/lib/api';
import { claimPlayback, getPlaybackRate, isClaimed, nextPlaybackRate, releasePlayback } from '@/lib/voicePlayback';
import { describeDuration, formatDuration, safeWaveform } from '@/lib/voice';

interface VoiceMessagePlayerProps {
  /**
   * The audio file: an Orbit file path/URL (fetched with the signed-in session when play is first pressed, so nothing is
   * downloaded before that) or a local `blob:` URL (the recorder's preview).
   */
  src: string;
  /** Length recorded by the sender. The audio file itself is unreliable here (MediaRecorder files report no duration). */
  durationMs: number;
  waveform?: number[];
  /** Extra controls on the right (e.g. a download link). */
  trailing?: React.ReactNode;
}

type Status = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

const SEEK_STEP_MS = 5000;

/**
 * Waits until the browser knows the clip's real length. Files made by MediaRecorder start with an unknown (Infinity)
 * duration, and until it is known most browsers can't jump to a position; seeking to "far past the end" makes them
 * read to the end and work it out.
 */
function resolveDuration(audio: HTMLAudioElement): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      audio.removeEventListener('timeupdate', onTime);
      clearTimeout(timer);
      resolve();
    };
    const onTime = () => {
      if (Number.isFinite(audio.duration)) done();
    };
    audio.addEventListener('timeupdate', onTime);
    timer = setTimeout(done, 2000); // never hang on a browser that doesn't cooperate
    audio.currentTime = 1e101;
  });
}

/** A voice message: play/pause, a waveform that doubles as a seek bar, time, and playback speed. */
export const VoiceMessagePlayer: React.FC<VoiceMessagePlayerProps> = ({ src, durationMs, waveform, trailing }) => {
  const id = useId();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fixingRef = useRef(false); // true while resolveDuration briefly jumps to the end: its events are not real
  const pendingSeekRef = useRef<number | null>(null);
  const seekRef = useRef<(ms: number) => Promise<void>>(async () => {}); // seek() is declared after play(), which uses it
  const blobUrlRef = useRef<string | null>(null); // the downloaded clip, played from memory
  const generationRef = useRef(0); // bumped whenever playback is torn down, so a download that finishes late is dropped
  const [status, setStatus] = useState<Status>('idle');
  const [positionMs, setPositionMs] = useState(0);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [rate, setRate] = useState(1);

  const total = Math.max(1, Number.isFinite(durationMs) ? durationMs : 1);
  const bars = useMemo(() => safeWaveform(waveform), [waveform]);

  useEffect(() => setRate(getPlaybackRate()), []);

  const dispose = useCallback(() => {
    generationRef.current++;
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    blobUrlRef.current = null;
    const audio = audioRef.current;
    audioRef.current = null;
    pendingSeekRef.current = null;
    fixingRef.current = false;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load(); // drops any buffered data and open connection
    }
    releasePlayback(id);
  }, [id]);

  // A different file (or the player going away) always ends playback and frees the audio element.
  useEffect(() => {
    setStatus('idle');
    setPositionMs(0);
    return dispose;
  }, [src, dispose]);

  // Smooth progress while playing.
  useEffect(() => {
    if (status !== 'playing') return;
    let frame = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !fixingRef.current) setPositionMs(Math.min(total, audio.currentTime * 1000));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [status, total]);

  /**
   * Downloads the clip with the app's own signed-in API client and returns a local URL for it, or null if playback was
   * torn down meanwhile. `<audio src>` can't send the sign-in token, so it would depend on a cookie that browsers drop
   * across hosts, ports and privacy settings; this works wherever the rest of the app does. The server marks files
   * cacheable, so replays come from the browser cache.
   */
  const loadSource = useCallback(async (): Promise<string | null> => {
    if (/^(blob|data):/i.test(src)) return src;
    if (blobUrlRef.current) return blobUrlRef.current;
    const generation = generationRef.current;
    const res = await api.get<Blob>(src, { responseType: 'blob', timeout: 30_000 });
    if (generation !== generationRef.current) return null;
    blobUrlRef.current = URL.createObjectURL(res.data);
    return blobUrlRef.current;
  }, [src]);

  const createAudio = useCallback((url: string): HTMLAudioElement => {
    const audio = new Audio();
    audio.preload = 'none';
    audio.src = url;
    audio.addEventListener('playing', () => !fixingRef.current && setStatus('playing'));
    audio.addEventListener('waiting', () => !fixingRef.current && !audio.paused && setStatus('loading'));
    audio.addEventListener('pause', () => !fixingRef.current && !audio.ended && setStatus('paused'));
    audio.addEventListener('ended', () => {
      if (fixingRef.current) return;
      setStatus('paused');
      setPositionMs(0);
      audio.currentTime = 0;
      releasePlayback(id);
    });
    audio.addEventListener('error', () => {
      if (!audio.getAttribute('src')) return; // we cleared it ourselves
      console.warn('Voice message could not be played', audio.error?.code, audio.error?.message);
      setStatus('error');
      releasePlayback(id);
    });
    audioRef.current = audio;
    return audio;
  }, [id]);

  const play = useCallback(async () => {
    // Claim first: starting this message pauses any other, even while this one is still downloading.
    claimPlayback(id, () => {
      audioRef.current?.pause();
      setStatus((s) => (s === 'loading' && !audioRef.current ? 'idle' : s));
    });
    setStatus('loading');
    let audio = audioRef.current;
    if (!audio) {
      const generation = generationRef.current;
      let url: string | null;
      try {
        url = await loadSource();
      } catch (err) {
        if (generation === generationRef.current) {
          console.warn('Voice message could not be downloaded', (err as { response?: { status?: number } })?.response?.status ?? err);
          setStatus('error');
          releasePlayback(id);
        }
        return;
      }
      if (!url || generation !== generationRef.current) return; // torn down while downloading
      if (!isClaimed(id)) return; // another message started while this one downloaded: leave it be
      audio = createAudio(url);
    }
    audio.playbackRate = rate;
    // A point picked before the clip loaded: start playing (muted), then jump there with seek(), which first works out
    // the length. Recorded WebM can't seek until then, so setting currentTime here would quietly start from 0.
    const startAt = pendingSeekRef.current;
    pendingSeekRef.current = null;
    if (startAt !== null) audio.muted = true;
    try {
      await audio.play();
    } catch (err) {
      audio.muted = false;
      // A quick pause (or another message starting) interrupts play(): not an error.
      if ((err as DOMException)?.name === 'AbortError') return;
      console.warn('Voice message could not be played', err);
      setStatus('error');
      releasePlayback(id);
      return;
    }
    if (startAt !== null) {
      try {
        await seekRef.current(startAt);
      } finally {
        audio.muted = false;
      }
    }
  }, [id, rate, loadSource, createAudio]);

  const toggle = () => {
    if (status === 'error') {
      dispose(); // start clean: a fresh download and element
      void play();
      return;
    }
    if (status === 'loading' && !audioRef.current) {
      dispose(); // pressed again while still downloading: cancel
      releasePlayback(id);
      setStatus('idle');
      return;
    }
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
    else void play();
  };

  const seek = useCallback(
    // `andPlay`: a click on the waveform plays from there; keyboard steps only move the position.
    async (ms: number, andPlay = false) => {
      const target = Math.max(0, Math.min(total, ms));
      setPositionMs(target);
      const audio = audioRef.current;
      if (!audio || audio.readyState < 1) {
        pendingSeekRef.current = target; // nothing loaded yet: playback will start from here
        if (andPlay) void play();
        return;
      }
      const wasPlaying = !audio.paused;
      if (!Number.isFinite(audio.duration)) {
        fixingRef.current = true;
        try {
          await resolveDuration(audio);
        } finally {
          fixingRef.current = false;
        }
      }
      if (audioRef.current !== audio) return; // disposed meanwhile
      audio.currentTime = target / 1000;
      if (wasPlaying) audio.play().catch(() => setStatus('paused'));
      else if (andPlay) void play();
      else setStatus('paused');
    },
    [total, play],
  );
  seekRef.current = seek;

  const cycleRate = () => {
    const next = nextPlaybackRate(rate);
    setRate(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  // ---- seeking with the pointer (click or drag on the waveform) and keyboard ----
  const trackRef = useRef<HTMLDivElement>(null);
  const msAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * total;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setScrubMs(msAt(e.clientX));
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (scrubMs !== null) setScrubMs(msAt(e.clientX));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (scrubMs === null) return;
    const target = msAt(e.clientX);
    setScrubMs(null);
    void seek(target, true);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const current = scrubMs ?? positionMs;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') void seek(current + SEEK_STEP_MS);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') void seek(current - SEEK_STEP_MS);
    else if (e.key === 'Home') void seek(0);
    else if (e.key === 'End') void seek(total);
    else return;
    e.preventDefault();
  };

  const shownMs = scrubMs ?? positionMs;
  const progress = Math.min(1, shownMs / total);
  const active = status === 'playing' || status === 'loading' || shownMs > 0;
  const isPlaying = status === 'playing' || status === 'loading';
  const failed = status === 'error';

  return (
    <div
      className="inline-flex items-center gap-2.5 w-full max-w-[340px] rounded-xl border pl-2 pr-3 py-2 select-none"
      style={{ background: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}
    >
      <button
        type="button"
        onClick={toggle}
        aria-label={failed ? 'Retry voice message' : isPlaying ? 'Pause voice message' : 'Play voice message'}
        className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition hover:brightness-95 active:scale-95"
        style={{ background: failed ? 'var(--theme-bg-surface-hover)' : 'var(--theme-primary)', color: failed ? 'var(--theme-text)' : 'var(--theme-primary-text)' }}
      >
        {status === 'loading' ? (
          <Loader2 size={16} className="animate-spin" />
        ) : failed ? (
          <RotateCcw size={15} />
        ) : isPlaying ? (
          <Pause size={16} fill="currentColor" />
        ) : (
          <Play size={16} fill="currentColor" className="ml-0.5" />
        )}
      </button>

      {failed ? (
        <span className="flex-1 min-w-0 flex items-center gap-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }} role="alert">
          <AlertTriangle size={13} className="shrink-0" />
          Can&apos;t play this voice message
        </span>
      ) : (
        <>
          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label="Voice message position"
            aria-valuemin={0}
            aria-valuemax={Math.round(total / 1000)}
            aria-valuenow={Math.round(shownMs / 1000)}
            aria-valuetext={`${describeDuration(shownMs)} of ${describeDuration(total)}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={() => setScrubMs(null)}
            onKeyDown={onKeyDown}
            className="relative flex-1 min-w-0 h-8 flex items-center gap-[2px] cursor-pointer touch-none rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{ outlineColor: 'var(--theme-primary)' }}
          >
            {bars.map((h, i) => {
              const played = (i + 0.5) / bars.length <= progress;
              return (
                <span
                  key={i}
                  className="flex-1 rounded-full"
                  style={{
                    height: `${h}%`,
                    minHeight: 3,
                    background: played ? 'var(--theme-primary)' : 'color-mix(in srgb, var(--theme-text-muted) 45%, transparent)',
                  }}
                />
              );
            })}
            {/* Slider thumb (like the mobile player's): marks the position, grows while dragged. */}
            <span
              aria-hidden
              className="pointer-events-none absolute top-1/2 rounded-full transition-[width,height] duration-100"
              style={{
                width: scrubMs !== null ? 16 : 12,
                height: scrubMs !== null ? 16 : 12,
                left: `${progress * 100}%`,
                transform: 'translate(-50%, -50%)',
                background: 'var(--theme-primary)',
                boxShadow: '0 0 0 2px var(--theme-bg-surface)',
              }}
            />
          </div>
          <span className="shrink-0 text-[11px] tabular-nums w-[34px] text-right" style={{ color: 'var(--theme-text-muted)' }}>
            {formatDuration(active ? shownMs : total)}
          </span>
          {status !== 'idle' && (
            <button
              type="button"
              onClick={cycleRate}
              aria-label={`Playback speed ${rate}x. Change speed`}
              className="shrink-0 text-[11px] font-semibold tabular-nums rounded-md px-1.5 py-0.5 transition hover:bg-[var(--theme-fill-hover)]"
              style={{ color: 'var(--theme-text-muted)' }}
            >
              {rate}×
            </button>
          )}
        </>
      )}
      {trailing}
    </div>
  );
};
