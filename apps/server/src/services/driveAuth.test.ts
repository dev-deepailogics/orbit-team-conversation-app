// The signed OAuth state is what stops someone finishing a Google connect that another user started.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openConnectState, sealConnectState } from './driveAuth.js';

process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
const data = { workspaceId: 'ws-1', userId: 'user-1' };

describe('Google connect state', () => {
  it('round-trips', () => {
    assert.deepEqual(openConnectState(sealConnectState(data)), data);
  });

  it('rejects a tampered body', () => {
    const [, mac] = sealConnectState(data).split('.');
    const forged = Buffer.from(JSON.stringify({ ...data, userId: 'attacker', exp: Date.now() + 60_000 })).toString('base64url');
    assert.equal(openConnectState(`${forged}.${mac}`), null);
  });

  it('rejects an expired state', () => {
    const state = sealConnectState(data, Date.now() - 11 * 60 * 1000);
    assert.equal(openConnectState(state), null);
  });

  it('rejects junk and a different secret', () => {
    assert.equal(openConnectState(undefined), null);
    assert.equal(openConnectState('a.b.c'), null);
    const state = sealConnectState(data);
    process.env.GOOGLE_CLIENT_SECRET = 'other-secret';
    assert.equal(openConnectState(state), null);
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  });
});
