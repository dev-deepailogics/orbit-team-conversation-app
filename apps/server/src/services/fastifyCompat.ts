import type { FastifyInstance } from 'fastify';

/**
 * Keeps Fastify 4 behaviour for body-less DELETE/OPTIONS requests after the Fastify 5 upgrade.
 *
 * Fastify 4 only parsed a DELETE/OPTIONS body when the request announced one (Content-Length or Transfer-Encoding).
 * Fastify 5 parses whenever a Content-Type is present, so a client that sends `Content-Type: application/json` on a
 * DELETE without a body now gets 400 FST_ERR_CTP_EMPTY_JSON_BODY. Dropping the Content-Type in that exact case restores
 * the previous result; requests that do carry a body are untouched.
 */
export function keepBodylessDeleteCompatible(fastify: FastifyInstance): void {
  fastify.addHook('onRequest', async (request) => {
    if (request.method !== 'DELETE' && request.method !== 'OPTIONS') return;
    const headers = request.headers;
    if (headers['content-type'] !== undefined && headers['content-length'] === undefined && headers['transfer-encoding'] === undefined) {
      delete headers['content-type'];
    }
  });
}
