// Reads and deletes are routed by file key: "gdrive/<workspaceId>/<driveFileId>" is Drive, anything else is local.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseDriveKey } from './storage.js';

describe('parseDriveKey', () => {
  it('reads a Drive key', () => {
    assert.deepEqual(parseDriveKey('gdrive/ws-1/1AbCdEf'), { workspaceId: 'ws-1', fileId: '1AbCdEf' });
  });

  it('leaves local keys to the local driver', () => {
    assert.equal(parseDriveKey('workspaces/ws-1/2026-11/123-abc-photo.png'), null);
  });

  it('rejects malformed Drive keys', () => {
    assert.equal(parseDriveKey('gdrive/ws-1'), null);
    assert.equal(parseDriveKey('gdrive//file'), null);
    assert.equal(parseDriveKey('gdrive/ws-1/file/extra'), null);
  });
});
