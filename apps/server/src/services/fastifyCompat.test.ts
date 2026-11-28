import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify, { type InjectOptions } from 'fastify';
import { keepBodylessDeleteCompatible } from './fastifyCompat.js';

// Expected results are those of Fastify 4.29.1 for the same requests.
test('body-handling matches Fastify 4 for DELETE / POST', async () => {
  const app = Fastify({ logger: false });
  keepBodylessDeleteCompatible(app);
  app.delete('/x', async (req) => ({ body: req.body ?? null }));
  app.post('/x', async (req) => ({ body: req.body ?? null }));

  const cases: Array<[string, InjectOptions, number]> = [
    ['DELETE, JSON header, no body', { method: 'DELETE', url: '/x', headers: { 'content-type': 'application/json' } }, 200],
    ['DELETE, no header, no body', { method: 'DELETE', url: '/x' }, 200],
    ['DELETE, JSON body', { method: 'DELETE', url: '/x', headers: { 'content-type': 'application/json' }, payload: '{"a":1}' }, 200],
    ['DELETE, JSON header, invalid body', { method: 'DELETE', url: '/x', headers: { 'content-type': 'application/json' }, payload: '{bad' }, 400],
    ['POST, JSON header, no body', { method: 'POST', url: '/x', headers: { 'content-type': 'application/json' } }, 400],
    ['POST, JSON body', { method: 'POST', url: '/x', headers: { 'content-type': 'application/json' }, payload: '{}' }, 200],
  ];
  for (const [name, req, expected] of cases) {
    assert.equal((await app.inject(req)).statusCode, expected, name);
  }

  // A DELETE that does carry a body is still parsed.
  const withBody = await app.inject({ method: 'DELETE', url: '/x', headers: { 'content-type': 'application/json' }, payload: '{"a":1}' });
  assert.deepEqual(withBody.json(), { body: { a: 1 } });
  await app.close();
});
