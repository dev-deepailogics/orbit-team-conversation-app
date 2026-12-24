import { Presence } from './useTeamPresence';
import { parseBreakReason } from './breakStatus';

/** Status text from a person's check-in state and whether they are connected to Orbit right now. */
export function userStatusLabel(presence: Presence, connected: boolean, breakReason?: string): string {
  if (presence === 'break') {
    if (breakReason) return `Break (${parseBreakReason(breakReason).text})`;
    return connected ? 'Break' : 'Break (Away)';
  }
  if (presence === 'working') return connected ? 'Checked In (Online)' : 'Checked In (Away)';
  return connected ? 'Checked Out (Online)' : 'Checked Out (Offline)';
}
