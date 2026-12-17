'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { VOICE_MESSAGE_LIMITS } from '@orbit/types';
import { AlertTriangle, Loader2, RotateCcw, Send, Trash2 } from '@/components/ui/icons';
import { useVoiceRecorder, type VoiceClip } from '@/lib/useVoiceRecorder';
import { formatDuration, MIN_BAR } from '@/lib/voice';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';

interface VoiceRecorderBarProps {
  /** Called once with the finished clip when the user sends it. The parent then closes the bar. */
  onSend: (clip: VoiceClip) => void;
  /** Called after the recording was cancelled or failed and the user closed it. */
  onClose: () => void;
}

const iconButton =
  'shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition hover:bg-[var(--theme-fill-hover)] disabled:opacity-40';

/**
 * Records a voice message inside the composer: starts as soon as it opens, then Stop (to listen first) or Send (stops and
 * sends at once), or the bin / Esc to throw it away. Mounting starts the microphone and unmounting always releases it, so
 * give it a `key` that changes with the conversation and it can never send a clip to the wrong one.
 */
export const VoiceRecorderBar: React.FC<VoiceRecorderBarProps> = ({ onSend, onClose }) => {
  const { phase, elapsedMs, live, clip, error, start, stop, discard } = useVoiceRecorder();
  const sendWhenReady = useRef(false);
  const sent = useRef(false);

  useEffect(() => {
    void start();
  }, [start]);

  const cancel = useCallback(() => {
    sendWhenReady.current = false;
    discard();
    onClose();
  }, [discard, onClose]);

  const send = useCallback(() => {
    if (sent.current) return; // a double click must never send twice
    if (phase === 'recording') {
      sendWhenReady.current = true;
      stop();
      return;
    }
    if (phase === 'recorded' && clip) {
      sent.current = true;
      onSend(clip);
    }
  }, [phase, clip, stop, onSend]);

  // "Send" pressed while still recording: the clip arrives a moment after stop(), then goes out.
  useEffect(() => {
    if (sendWhenReady.current && phase === 'recorded' && clip) send();
    if (phase === 'error') sendWhenReady.current = false;
  }, [phase, clip, send]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cancel]);

  const retry = () => {
    discard();
    void start();
  };

  const nearLimit = elapsedMs >= VOICE_MESSAGE_LIMITS.maxDurationMs - 30_000;
  const status =
    phase === 'starting' ? 'Waiting for microphone' : phase === 'recording' ? 'Recording' : phase === 'recorded' ? 'Recording ready' : '';

  return (
    <div className="px-3 py-2.5 flex items-center gap-2 min-h-[60px]" role="group" aria-label="Voice message recorder">
      <span className="sr-only" aria-live="polite">
        {status}
      </span>

      <button type="button" onClick={cancel} title="Discard (Esc)" aria-label="Discard voice message" className={iconButton} style={{ color: 'var(--theme-text-muted)' }}>
        <Trash2 size={17} />
      </button>

      {phase === 'starting' && (
        <span className="flex-1 flex items-center gap-2 text-sm" style={{ color: 'var(--theme-text-muted)' }}>
          <Loader2 size={15} className="animate-spin" />
          Allow microphone access to record…
        </span>
      )}

      {(phase === 'recording' || phase === 'stopping') && (
        <>
          <span className="shrink-0 flex items-center gap-2 text-sm tabular-nums font-medium" style={{ color: nearLimit ? '#DC2626' : 'var(--theme-text)' }}>
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" aria-hidden />
            {formatDuration(elapsedMs)}
          </span>
          <div className="flex-1 min-w-0 h-8 flex items-center justify-start gap-[2px] overflow-hidden" aria-hidden>
            {live.map((level, i) => (
              <span
                key={i}
                className="w-[3px] shrink-0 rounded-full"
                style={{ height: `${Math.max(MIN_BAR, Math.round(level * 100))}%`, minHeight: 3, background: 'var(--theme-primary)' }}
              />
            ))}
          </div>
          {nearLimit && phase === 'recording' && (
            <span className="shrink-0 text-xs" style={{ color: '#DC2626' }}>
              {formatDuration(VOICE_MESSAGE_LIMITS.maxDurationMs - elapsedMs)} left
            </span>
          )}
          <button
            type="button"
            onClick={stop}
            disabled={phase === 'stopping'}
            title="Stop and listen"
            aria-label="Stop recording"
            className={iconButton}
            style={{ color: 'var(--theme-text)' }}
          >
            <span className="w-3.5 h-3.5 rounded-[3px] bg-current" aria-hidden />
          </button>
        </>
      )}

      {phase === 'recorded' && clip && (
        <div className="flex-1 min-w-0">
          <VoiceMessagePlayer src={clip.previewUrl} durationMs={clip.durationMs} waveform={clip.waveform} />
        </div>
      )}

      {phase === 'error' && (
        <>
          <span className="flex-1 min-w-0 flex items-center gap-2 text-sm" style={{ color: 'var(--theme-text)' }} role="alert">
            <AlertTriangle size={15} className="shrink-0" style={{ color: '#DC2626' }} />
            <span className="min-w-0">{error}</span>
          </span>
          <button
            type="button"
            onClick={retry}
            className="shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg px-2.5 py-1.5 transition hover:bg-[var(--theme-fill-hover)]"
            style={{ color: 'var(--theme-primary)' }}
          >
            <RotateCcw size={13} />
            Try again
          </button>
        </>
      )}

      {phase !== 'error' && (
        <button
          type="button"
          onClick={send}
          disabled={phase === 'starting' || phase === 'stopping' || (phase === 'recorded' && !clip)}
          title="Send voice message"
          aria-label="Send voice message"
          className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition hover:brightness-95 disabled:opacity-40"
          style={{ background: 'var(--theme-primary)', color: 'var(--theme-primary-text)' }}
        >
          {phase === 'stopping' ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
        </button>
      )}
    </div>
  );
};
