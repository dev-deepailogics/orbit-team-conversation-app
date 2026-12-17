/**
 * Only one voice message plays at a time: starting one pauses whichever was playing (a message elsewhere in the list, a
 * thread, or the recorder's preview). Players register while playing and are released when they stop or go away.
 */
let active: { id: string; pause: () => void } | null = null;

export function claimPlayback(id: string, pause: () => void) {
  if (active && active.id !== id) active.pause();
  active = { id, pause };
}

/** Still the one that should be playing (nobody else has started since)? */
export const isClaimed = (id: string) => active?.id === id;

export function releasePlayback(id: string) {
  if (active?.id === id) active = null;
}

/** Playback speeds a voice message cycles through. */
export const PLAYBACK_RATES = [1, 1.5, 2] as const;

const RATE_KEY = 'orbit.voice.rate';
let rate: number = PLAYBACK_RATES[0];
let rateLoaded = false;

/** The speed the user last picked (kept on this device), so a listener who prefers 1.5x doesn't reset it every message. */
export function getPlaybackRate(): number {
  if (!rateLoaded && typeof window !== 'undefined') {
    rateLoaded = true;
    try {
      const saved = Number(window.localStorage.getItem(RATE_KEY));
      if ((PLAYBACK_RATES as readonly number[]).includes(saved)) rate = saved;
    } catch {
      // storage blocked: keep the default for this session
    }
  }
  return rate;
}

export function nextPlaybackRate(current: number): number {
  const i = (PLAYBACK_RATES as readonly number[]).indexOf(current);
  const next = PLAYBACK_RATES[(i + 1) % PLAYBACK_RATES.length];
  rate = next;
  try {
    window.localStorage.setItem(RATE_KEY, String(next));
  } catch {
    // ignore: the choice still applies for this session
  }
  return next;
}
