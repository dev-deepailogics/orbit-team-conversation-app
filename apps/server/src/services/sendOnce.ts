/**
 * Retry-safe sending. A client that sent a message and never saw the answer (a timeout, a dropped connection, a reload)
 * sends it again with the same clientId; that send returns the message created the first time instead of posting it a
 * second time, and is not broadcast again. Also when the first send is still running: it waits for it.
 * Kept in memory for a while, per user: enough for retries, which happen within minutes.
 */

const TTL_MS = 15 * 60_000;
const MAX_ENTRIES = 10_000;

interface Entry {
  at: number;
  result: Promise<unknown>;
}
const sends = new Map<string, Entry>();

const prune = (now: number) => {
  // Oldest first (insertion order): drop what has expired, and the oldest beyond the cap
  for (const [key, entry] of sends) {
    if (now - entry.at <= TTL_MS && sends.size <= MAX_ENTRIES) break;
    sends.delete(key);
  }
};

/**
 * Runs `send` (which creates, broadcasts and returns the sender's copy of the message), or returns what an earlier send
 * with the same `clientId` from the same user returned. Without a clientId it simply sends. A send that failed is
 * forgotten, so the next attempt sends for real.
 */
export async function sendOnce<T>(userId: string, clientId: string | undefined, send: () => Promise<T>): Promise<T> {
  if (!clientId) return send();
  const key = `${userId}:${clientId}`;
  const now = Date.now();
  prune(now);

  const prior = sends.get(key);
  if (prior) {
    try {
      return (await prior.result) as T;
    } catch {
      // the earlier attempt failed: this one sends
    }
  }

  const result = send();
  sends.set(key, { at: now, result });
  result.catch(() => {
    if (sends.get(key)?.result === result) sends.delete(key);
  });
  return result;
}

/** Tests only. */
export const resetSendOnce = () => sends.clear();
