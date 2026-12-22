import type { UserAvailabilityRecord, UserStatus } from '@orbit/types';

export type Presence = 'working' | 'break' | 'off';

// Same list as web (apps/web/src/components/availability/EmployeeAvailabilityHeader.tsx).
export const BREAK_REASONS = ['Lunch', 'Namaz', 'Tea Break', 'Personal', 'Meeting / Discussion', 'Other'];

// Web stores new reasons with their emoji in front ("🍽️ Lunch · back at 2"); older ones get their preset's
// (apps/web/src/components/availability/breakStatus.ts).
const BREAK_EMOJI: Record<string, string> = {
  lunch: '🍽️',
  namaz: '🕌',
  'tea break': '☕',
  personal: '🏠',
  'meeting / discussion': '🗓️',
  other: '💬',
};
const LEADING_EMOJI =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})(?:\uFE0F|\u20E3|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D\p{Extended_Pictographic})*/u;

export function breakEmoji(reason?: string | null): string {
  const raw = reason?.trim() ?? '';
  return raw.match(LEADING_EMOJI)?.[0] ?? BREAK_EMOJI[raw.split(' · ')[0].trim().toLowerCase()] ?? '⏸️';
}

// Checking out before this many worked hours asks for confirmation (matches web).
export const FULL_SHIFT_HOURS = 8;

// In Orbit right now (any device). Matches web's isLiveOnline.
export const isOnline = (s: UserStatus | null | undefined) => s === 'ONLINE' || s === 'IN_HUDDLE';

// The open break has no end time; fall back to the latest if the server omitted it (matches web).
export const openBreakReason = (r: UserAvailabilityRecord | null | undefined): string | undefined => {
  const breaks = r?.breaks ?? [];
  return (breaks.find(b => !b.availableAfterBreak) ?? breaks.at(-1))?.breakReason || undefined;
};

export const presenceOf = (r: UserAvailabilityRecord | null | undefined): Presence =>
  !r?.isAvailable ? 'off' : r.isOnBreak ? 'break' : 'working';

// (now - check-in) - breaks, with an open break counted up to now (so it freezes while on break).
export function workedSeconds(r: UserAvailabilityRecord | null | undefined, now: number): number {
  if (!r?.isAvailable) return 0;
  let breakMs = 0;
  for (const b of r.breaks ?? []) {
    const end = b.availableAfterBreak ? new Date(b.availableAfterBreak).getTime() : now;
    breakMs += Math.max(0, end - new Date(b.breakStartTime).getTime());
  }
  return Math.max(0, Math.floor((now - new Date(r.availableTime).getTime() - breakMs) / 1000));
}

// 45s → 12m → 1h 23m
export function formatElapsed(secs: number): string {
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
}

export function presenceLabel(r: UserAvailabilityRecord | null | undefined, now: number): string {
  const p = presenceOf(r);
  if (p === 'off') return 'Checked out';
  if (p === 'break') return `On break${r?.breaks?.at(-1)?.breakReason ? ` · ${r.breaks.at(-1)!.breakReason}` : ''}`;
  return `Available · ${formatElapsed(workedSeconds(r, now))}`;
}

// A DM header's subtitle: "Active · Working", "Offline · On break · Lunch", "Offline · Checked out".
export function peerStatusLabel(online: boolean, presence: Presence, breakReason?: string): string {
  const checkIn =
    presence === 'working'
      ? 'Working'
      : presence === 'break'
      ? `On break${breakReason ? ` · ${breakReason}` : ''}`
      : 'Checked out';
  return `${online ? 'Active' : 'Offline'} · ${checkIn}`;
}
