import {
  dbToLevel,
  formatDuration,
  MIN_BAR,
  playableOn,
  safeWaveform,
  toWaveform,
  voiceFileName,
} from '../src/features/chat/voice';

test('formatDuration', () => {
  expect(formatDuration(0)).toBe('0:00');
  expect(formatDuration(65_400)).toBe('1:05');
  expect(formatDuration(-5)).toBe('0:00');
  expect(formatDuration(NaN)).toBe('0:00');
});

test('dbToLevel maps dBFS to 0-1', () => {
  expect(dbToLevel(-160)).toBe(0);
  expect(dbToLevel(0)).toBe(1);
  expect(dbToLevel(-30)).toBeCloseTo(0.5);
  expect(dbToLevel(undefined)).toBe(0);
  expect(dbToLevel(-Infinity)).toBe(0);
});

test('toWaveform gives exactly N bars scaled to the loudest', () => {
  const w = toWaveform([0.1, 0.5, 0.25, 0, 1, 0.2], 3);
  expect(w).toEqual([50, 25, 100]);
  expect(toWaveform([], 4)).toEqual([MIN_BAR, MIN_BAR, MIN_BAR, MIN_BAR]);
  expect(toWaveform([0, 0], 2)).toEqual([MIN_BAR, MIN_BAR]);
  // fewer samples than bars still fills every bar
  expect(toWaveform([1], 48)).toHaveLength(48);
  expect(toWaveform([NaN, 2, -1], 3).every(v => v >= MIN_BAR && v <= 100)).toBe(
    true,
  );
});

test('toWaveform: one loud spike does not flatten the rest', () => {
  // Speech alternating 0.1 / 0.2, with a single click at bar 16.
  const samples = Array.from({ length: 48 }, (_, i) => (i === 16 ? 1 : i % 2 ? 0.2 : 0.1));
  const w = toWaveform(samples, 48);
  expect(w[16]).toBe(100);
  expect(w.filter((_, i) => i % 2 === 1).every(v => v === 100)).toBe(true);
  expect(w.filter((_, i) => i % 2 === 0 && i !== 16).every(v => v === 50)).toBe(true);
});

test('toWaveform: a lone sound in silence is still drawn', () => {
  // Below the 95th percentile everything is silent, so it falls back to the loudest bar.
  const w = toWaveform(Array.from({ length: 48 }, (_, i) => (i === 10 ? 0.5 : 0)), 48);
  expect(w[10]).toBe(100);
  expect(w.filter((_, i) => i !== 10).every(v => v === MIN_BAR)).toBe(true);
});

test('safeWaveform clamps server data', () => {
  expect(safeWaveform(undefined, 2)).toEqual([30, 30]);
  expect(safeWaveform([150, -3, 'x', 50])).toEqual([100, MIN_BAR, MIN_BAR, 50]);
});

test('voiceFileName', () => {
  expect(voiceFileName(new Date(2026, 11, 17, 14, 5, 9))).toBe(
    'Voice message 2026-12-17 14-05-09.m4a',
  );
});

test('playableOn: iOS cannot play WebM/Ogg', () => {
  expect(playableOn('ios', 'audio/webm', 'a.webm')).toBe(false);
  expect(playableOn('ios', 'audio/ogg', 'a.ogg')).toBe(false);
  expect(playableOn('ios', 'audio/mp4', 'a.m4a')).toBe(true);
  expect(playableOn('android', 'audio/webm', 'a.webm')).toBe(true);
});
