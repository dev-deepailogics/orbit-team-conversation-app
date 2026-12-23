import { VOICE_MESSAGE_LIMITS } from '@orbit/types';

/**
 * Pure helpers for voice messages (no browser APIs at import time, so they run anywhere and are unit-tested).
 */

/**
 * Formats best first. AAC in MP4 first because iOS can't play WebM/Ogg at all; Safari and recent Chrome/Edge can record it.
 * Firefox (and Chrome without an AAC encoder) fall back to Opus in WebM/Ogg, which the server converts to .m4a on upload.
 * Bare `audio/mp4` is last: Chrome accepts it but puts Opus inside, which iOS plays unreliably and the server won't convert.
 */
const MIME_PREFERENCE = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

/** The best recording format this browser can produce, or '' to let it choose its own default. */
export function pickRecorderMimeType(isSupported: (type: string) => boolean): string {
  for (const type of MIME_PREFERENCE) {
    try {
      if (isSupported(type)) return type;
    } catch {
      // some browsers throw on formats they don't know; try the next
    }
  }
  return '';
}

/** `audio/webm;codecs=opus` -> `audio/webm`. Stored and served by type/subtype only. */
export const baseMimeType = (type: string) => (type.split(';', 1)[0] || '').trim().toLowerCase();

/** File extension for a recorded type, so the stored file has a name that matches what is in it. */
export function recordingExtension(type: string): string {
  const base = baseMimeType(type);
  if (base === 'audio/mp4' || base === 'audio/x-m4a' || base === 'audio/aac') return 'm4a';
  if (base === 'audio/ogg') return 'ogg';
  return 'webm';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `Voice message 2026-12-17 14-05-09.webm` (no characters that file systems reject). */
export function voiceFileName(at: Date, type: string): string {
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const time = `${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`;
  return `Voice message ${day} ${time}.${recordingExtension(type)}`;
}

/** 0 -> "0:00", 65_400 -> "1:05". Rounds to the nearest second; never negative or NaN. */
export function formatDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

/** Spoken form for screen readers: "1 minute 5 seconds". */
export function describeDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  const parts = [m ? `${m} minute${m === 1 ? '' : 's'}` : '', s || !m ? `${s} second${s === 1 ? '' : 's'}` : ''];
  return parts.filter(Boolean).join(' ');
}

/** Lowest a bar is drawn, so silence still shows a flat line rather than nothing. */
export const MIN_BAR = 4;

/**
 * Turns the loudness samples taken while recording (any number, 0-1 each) into exactly `bars` integers 0-100 for the
 * waveform: each bar is the loudest sample in its slice, and the whole thing is scaled so the 95th-percentile bar is full
 * height (a quiet speaker still gets a readable waveform, and one loud click can't flatten it). Silence gives a flat
 * line. Never returns NaN or out-of-range values.
 */
export function toWaveform(samples: ArrayLike<number>, bars: number = VOICE_MESSAGE_LIMITS.waveformBars): number[] {
  const count = Math.max(1, Math.floor(bars));
  const clean: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    clean.push(Number.isFinite(v) && v > 0 ? Math.min(1, v) : 0);
  }
  if (clean.length === 0) return Array.from({ length: count }, () => MIN_BAR);

  const peaks: number[] = [];
  for (let b = 0; b < count; b++) {
    // Slices tile the samples exactly; with fewer samples than bars each bar still takes at least one.
    const from = Math.min(clean.length - 1, Math.floor((b * clean.length) / count));
    const to = Math.max(from + 1, Math.floor(((b + 1) * clean.length) / count));
    let peak = 0;
    for (let i = from; i < to && i < clean.length; i++) peak = Math.max(peak, clean[i]);
    peaks.push(peak);
  }
  // Scaled to the 95th-percentile bar, not the loudest: one tap or plosive would otherwise flatten the speech around it.
  // The few bars above it are capped at full height.
  const sorted = [...peaks].sort((a, b) => a - b);
  const reference = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || sorted[sorted.length - 1];
  if (reference <= 0) return peaks.map(() => MIN_BAR);
  return peaks.map((p) => Math.max(MIN_BAR, Math.min(100, Math.round((p / reference) * 100))));
}

/** Clamps whatever came back from the server (older rows, odd data) to bars that can be drawn. */
export function safeWaveform(waveform: unknown, bars: number = VOICE_MESSAGE_LIMITS.waveformBars): number[] {
  if (!Array.isArray(waveform) || waveform.length === 0) return Array.from({ length: bars }, () => 30);
  return waveform.map((v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(MIN_BAR, Math.min(100, v)) : MIN_BAR));
}

/** RMS loudness (0-1) of one block of time-domain samples (bytes centred on 128, as AnalyserNode.getByteTimeDomainData). */
export function rmsLevel(bytes: ArrayLike<number>): number {
  if (bytes.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    const v = (bytes[i] - 128) / 128;
    sum += v * v;
  }
  // Speech RMS rarely passes ~0.35, so lift it for display; the waveform is normalised to its loudest bar afterwards.
  return Math.min(1, Math.sqrt(sum / bytes.length) * 2.5);
}
