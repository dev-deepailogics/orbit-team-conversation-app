// MEGA storage: key routing, sealed sessions, and the messages shown for MEGA errors. No network.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeLoginError,
  initMegaSessionKey,
  isMegaSessionError,
  megaErrorCode,
  openSession,
  sealSession,
  type MegaSession,
} from './megaAuth.js';
import { megaUploadProblem, parseMegaKey } from './megaStorage.js';
import { parseDriveKey } from './storage.js';

const megaError = (text: string) => new Error(text);

describe('parseMegaKey', () => {
  it('reads a MEGA key', () => {
    assert.deepEqual(parseMegaKey('mega/ws-1/AbCd_-12'), { workspaceId: 'ws-1', nodeId: 'AbCd_-12' });
  });

  it('leaves local and Drive keys alone, and Drive leaves MEGA keys alone', () => {
    assert.equal(parseMegaKey('workspaces/ws-1/2026-12/123-abc-photo.png'), null);
    assert.equal(parseMegaKey('gdrive/ws-1/1AbCdEf'), null);
    assert.equal(parseDriveKey('mega/ws-1/AbCd_-12'), null);
  });

  it('rejects malformed MEGA keys', () => {
    assert.equal(parseMegaKey('mega/ws-1'), null);
    assert.equal(parseMegaKey('mega//AbCd_-12'), null);
    assert.equal(parseMegaKey('mega/ws-1/AbCd_-12/extra'), null);
    assert.equal(parseMegaKey('mega/ws-1/short'), null);
    assert.equal(parseMegaKey('mega/ws-1/../../x'), null);
  });
});

describe('sealed MEGA sessions', () => {
  const session: MegaSession = { email: 'a@b.c', key: 'k3y', sid: 's1d', user: 'u', name: 'n', rsa: [[1, 2], [3]] };

  it('round-trips, and never stores the session in clear text', () => {
    initMegaSessionKey('x'.repeat(48));
    const sealed = sealSession(session);
    assert.deepEqual(openSession(sealed), session);
    assert.ok(!sealed.includes('s1d') && !sealed.includes('a@b.c'));
    assert.notEqual(sealSession(session), sealed, 'a fresh IV each time');
  });

  it('refuses a tampered value or one sealed under another secret', () => {
    initMegaSessionKey('x'.repeat(48));
    const sealed = sealSession(session);
    const [v, iv, tag, body] = sealed.split('.');
    const flipped = body[0] === 'A' ? `B${body.slice(1)}` : `A${body.slice(1)}`;
    assert.equal(openSession([v, iv, tag, flipped].join('.')), null);
    assert.equal(openSession('garbage'), null);
    initMegaSessionKey('y'.repeat(48));
    assert.equal(openSession(sealed), null);
  });
});

describe('MEGA errors', () => {
  it('reads the error code', () => {
    assert.equal(megaErrorCode(megaError('ESID (-15): Invalid or expired user session, please relogin')), 'ESID');
    assert.equal(megaErrorCode(megaError('socket hang up')), null);
    assert.equal(megaErrorCode(null), null);
  });

  it('treats an ended session or blocked account as "attach again"', () => {
    assert.equal(isMegaSessionError(megaError('ESID (-15): ...')), true);
    assert.equal(isMegaSessionError(megaError('EBLOCKED (-16): User blocked')), true);
    assert.equal(isMegaSessionError(megaError('EAGAIN (-3): ...')), false);
  });

  it('explains a failed attach without ever answering 401', () => {
    const cases: [string, boolean, string][] = [
      ['EMFAREQUIRED (-26): Multi-Factor Authentication Required', false, 'MEGA_2FA_REQUIRED'],
      ['EFAILED (-5): ...', true, 'MEGA_2FA_INVALID'],
      ['ENOENT (-9): Object (typically, node or user) not found. Wrong password?', false, 'MEGA_BAD_CREDENTIALS'],
      ['EBLOCKED (-16): User blocked', false, 'MEGA_ACCOUNT_BLOCKED'],
      ['ERATELIMIT (-4): ...', false, 'MEGA_BUSY'],
      ['fetch failed', false, 'MEGA_UNREACHABLE'],
      ['something unexpected', false, 'MEGA_LOGIN_FAILED'],
    ];
    for (const [message, codeGiven, expected] of cases) {
      const result = describeLoginError(megaError(message), codeGiven);
      assert.equal(result.code, expected, message);
      assert.notEqual(result.status, 401);
    }
  });

  it('names the reason an upload was refused', () => {
    assert.match(megaUploadProblem(megaError('EOVERQUOTA (-17): Request over quota'))!, /full/);
    assert.match(megaUploadProblem(megaError('ESID (-15): ...'))!, /attach MEGA again/);
    assert.equal(megaUploadProblem(Object.assign(new Error('x'), { megaUnavailable: 'down' })), 'down');
    assert.equal(megaUploadProblem(megaError('disk full')), null);
  });
});
