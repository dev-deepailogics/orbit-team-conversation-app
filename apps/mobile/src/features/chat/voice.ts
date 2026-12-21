// Voice-message helpers (pure, so they're unit-tested). Mirrors apps/web/src/lib/voice.ts.

// VOICE_MESSAGE_LIMITS in @orbit/types (a runtime value, so it can't be imported here): keep in step.
export const VOICE_LIMITS = {
  maxDurationMs: 10 * 60 * 1000,
  minDurationMs: 800,
  waveformBars: 48,
} as const;

// Both platforms record AAC in an MP4 container.
export const VOICE_MIME = 'audio/mp4';

// Lowest a bar is drawn, so silence still shows a flat line rather than nothing.
export const MIN_BAR = 4;

const pad = (n: number) => String(n).padStart(2, '0');

// Same name the web gives a recording: `Voice message 2026-12-17 14-05-09.m4a`.
export function voiceFileName(at: Date): string {
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(
    at.getDate(),
  )}`;
  const time = `${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(
    at.getSeconds(),
  )}`;
  return `Voice message ${day} ${time}.m4a`;
}

// 0 -> "0:00", 65_400 -> "1:05". Never negative or NaN.
export function formatDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

// The recorder reports loudness in dBFS (-160 silence … 0 loudest); speech sits around -40…-10. Maps to 0-1.
export function dbToLevel(db: number | undefined): number {
  if (db === undefined || !Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

// Loudness samples (0-1) → exactly `bars` integers 0-100: each bar is the loudest sample in its slice, scaled so the
// 95th-percentile bar is full height (one loud click can't flatten the speech). Same as the web, so clips look alike.
export function toWaveform(
  samples: ArrayLike<number>,
  bars: number = VOICE_LIMITS.waveformBars,
): number[] {
  const count = Math.max(1, Math.floor(bars));
  const clean: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    clean.push(Number.isFinite(v) && v > 0 ? Math.min(1, v) : 0);
  }
  if (clean.length === 0) return Array.from({ length: count }, () => MIN_BAR);

  const peaks: number[] = [];
  for (let b = 0; b < count; b++) {
    const from = Math.min(
      clean.length - 1,
      Math.floor((b * clean.length) / count),
    );
    const to = Math.max(from + 1, Math.floor(((b + 1) * clean.length) / count));
    let peak = 0;
    for (let i = from; i < to && i < clean.length; i++)
      peak = Math.max(peak, clean[i]);
    peaks.push(peak);
  }
  // Scaled to the 95th-percentile bar, not the loudest: one tap or plosive would otherwise flatten the speech around it.
  // The few bars above it are capped at full height.
  const sorted = [...peaks].sort((a, b) => a - b);
  const reference =
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ||
    sorted[sorted.length - 1];
  if (reference <= 0) return peaks.map(() => MIN_BAR);
  return peaks.map(p =>
    Math.max(MIN_BAR, Math.min(100, Math.round((p / reference) * 100))),
  );
}

// Clamps whatever came back from the server (older rows, odd data) to bars that can be drawn.
export function safeWaveform(
  waveform: unknown,
  bars: number = VOICE_LIMITS.waveformBars,
): number[] {
  if (!Array.isArray(waveform) || waveform.length === 0)
    return Array.from({ length: bars }, () => 30);
  return waveform.map(v =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(MIN_BAR, Math.min(100, v))
      : MIN_BAR,
  );
}

// iOS's player (AVPlayer) can't open WebM/Ogg, which Chrome and Firefox record on the web.
export const playableOn = (os: string, fileType: string, fileName: string) =>
  os !== 'ios' ||
  !(/webm|ogg/i.test(fileType) || /\.(webm|ogg|oga|opus)$/i.test(fileName));
