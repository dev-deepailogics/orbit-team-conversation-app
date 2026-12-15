import type { FastifyInstance } from 'fastify';

export const UPLOAD_PROGRESS_EVENT = 'upload:progress';

/**
 * Tells the uploader how far the file has got on its way into storage (the second leg, after it reached this server),
 * over their own socket room. Throttled; the browser matches it to its upload by `progressId`.
 */
export function uploadProgressReporter(fastify: FastifyInstance, userId: string, progressId: unknown, total: number) {
  if (typeof progressId !== 'string' || !/^[\w-]{1,80}$/.test(progressId) || !fastify.io || !(total > 0)) return undefined;
  let last = 0;
  const emit = (loaded: number) =>
    fastify.io.to(`user:${userId}`).emit(UPLOAD_PROGRESS_EVENT, { progressId, loaded: Math.min(loaded, total), total });
  emit(0); // tells the browser a second phase exists
  return (loaded: number) => {
    const now = Date.now();
    if (now - last < 250 && loaded < total) return;
    last = now;
    emit(loaded);
  };
}
