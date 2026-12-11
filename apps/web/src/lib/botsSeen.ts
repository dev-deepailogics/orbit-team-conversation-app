import { api } from "@/lib/api";

// The Bots tab was looked at: the server keeps when (per member, so every device's badge clears).
const pending = new Map<string, Promise<unknown>>();
export function markBotsSeen(channelId: string) {
  const p = api.post(`/api/channels/${channelId}/bots-read`).catch(() => {});
  pending.set(channelId, p);
  p.finally(() => {
    if (pending.get(channelId) === p) pending.delete(channelId);
  });
}

// Bot messages arriving while the Bots tab is open: one call per couple of seconds, not one per message
const timers = new Map<string, ReturnType<typeof setTimeout>>();
export function markBotsSeenSoon(channelId: string) {
  if (timers.has(channelId)) return;
  timers.set(
    channelId,
    setTimeout(() => {
      timers.delete(channelId);
      markBotsSeen(channelId);
    }, 2000),
  );
}

/** Resolves once a just-sent "seen" has landed, so a badge count fetched after it doesn't predate it. */
export const botsSeenSettled = (channelId: string) => pending.get(channelId) ?? Promise.resolve();
