// MEGA object storage: key routing, the driver against an in-memory MEGA account, sealed sessions and error messages.
// No network and no database.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import { Readable } from 'stream';
import { text } from 'stream/consumers';
import { MegaStorageDriver, StorageUnavailableError, isMegaKey, parseMegaKey, type MegaAccounts } from './megaStorage.js';
import {
  MEGA_AUTH_EXPIRED,
  MEGA_NOT_CONNECTED,
  describeLoginError,
  initMegaSessionKey,
  isMegaSessionError,
  megaErrorCode,
  openSession,
  sealSession,
  type MegaSession,
} from './megaAuth.js';

/** A stand-in for a signed-in megajs Storage: an in-memory folder tree whose files remember their bytes. */
function fakeStorage() {
  const files: Record<string, any> = {};
  let next = 0;
  const calls = { mkdir: 0, downloads: 0, failUploads: 0 };

  const makeFolder = (name: string): any => {
    const folder: any = { name, directory: true, children: [] };
    folder.mkdir = async (child: string) => {
      calls.mkdir += 1;
      const made = makeFolder(child);
      folder.children.push(made);
      return made;
    };
    folder.upload = ({ name: fileName, size }: { name: string; size: number }, source: any) => {
      const upload = new Readable({ read() {} }) as any;
      upload.complete = (async () => {
        if (calls.failUploads > 0) {
          calls.failUploads -= 1;
          throw new Error('ENOENT (-9): Object (typically, node or user) not found');
        }
        const data = Buffer.isBuffer(source) ? source : Buffer.concat(await source.toArray());
        assert.equal(data.length, size, 'size given to MEGA matches the bytes sent');
        const nodeId = `node${String(next++).padStart(4, '0')}`;
        const node: any = { nodeId, name: fileName, size, directory: false };
        node.download = (range: { start?: number; end?: number }) => {
          calls.downloads += 1;
          // megajs semantics: end is inclusive, and end 0 (or none) means "to the end".
          return Readable.from([data.subarray(range.start ?? 0, range.end ? range.end + 1 : data.length)]);
        };
        node.delete = async (permanent: boolean) => {
          assert.equal(permanent, true);
          delete files[nodeId];
        };
        files[nodeId] = node;
        folder.children.push(node);
        return node;
      })();
      return upload;
    };
    return folder;
  };

  return { storage: { root: makeFolder(''), files } as any, files, calls };
}

/** Workspace "ws1" has the fake account attached; any other workspace has none. */
function setup(state: { attached?: boolean; status?: typeof MEGA_AUTH_EXPIRED } = {}) {
  const mega = fakeStorage();
  const log = { refreshes: 0, notes: [] as unknown[] };
  const accounts: MegaAccounts = {
    get: async (workspaceId) => {
      if (workspaceId !== 'ws1' || state.attached === false) return MEGA_NOT_CONNECTED;
      if (state.status) return state.status;
      return { workspaceId, storage: mega.storage };
    },
    refresh: async () => void (log.refreshes += 1),
    noteError: (_ws, err) => void log.notes.push(err),
    folderName: async (channelId) => (channelId ? `#${channelId}` : 'Other files'),
  };
  return { driver: new MegaStorageDriver(accounts), ...mega, log };
}

const upload = (driver: MegaStorageDriver, body: string, workspaceId = 'ws1', name = 'hello.txt', channelId?: string) =>
  driver.uploadFile({ stream: Readable.from([Buffer.from(body)]), fileName: name, mimeType: 'text/plain', workspaceId, channelId });

const tempFiles = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('orbit-mega-')).length;

describe('MEGA keys', () => {
  it('reads "mega/<workspace>/<8-character handle>"', () => {
    assert.deepEqual(parseMegaKey('mega/ws-1/AbCd_-12'), { workspaceId: 'ws-1', handle: 'AbCd_-12' });
    assert.equal(isMegaKey('mega/ws-1/AbCd_-12'), true);
  });

  it('leaves local keys alone and rejects malformed MEGA keys', () => {
    assert.equal(isMegaKey('workspaces/ws-1/2026-12/123-abc-photo.png'), false);
    for (const bad of ['mega/ws-1', 'mega//AbCd_-12', 'mega/ws-1/AbCd_-12/extra', 'mega/ws-1/short', 'mega/ws-1/../../x']) {
      assert.equal(parseMegaKey(bad), null, bad);
    }
  });
});

describe('MegaStorageDriver', () => {
  it('a workspace without MEGA is left to the server (the upload stream untouched)', async () => {
    const { driver, calls } = setup();
    const stream = Readable.from([Buffer.from('local')]);
    const result = await driver.uploadFile({ stream, fileName: 'a.txt', mimeType: 'text/plain', workspaceId: 'other' });
    assert.equal(result, null);
    assert.equal(calls.mkdir, 0);
    assert.equal(await text(stream), 'local', 'the server can still read the whole file');
  });

  it('stores uploads in Orbit/<subfolder>, each folder made once, and reads them back', async () => {
    const { driver, storage, calls } = setup();
    const [a, b] = await Promise.all([upload(driver, 'hello world'), upload(driver, 'second')]);
    assert.ok(a && b);
    assert.equal(calls.mkdir, 2, '"Orbit" and "Other files", once each, even for concurrent uploads');
    assert.match(a.fileKey, /^mega\/ws1\/node\d{4}$/);
    assert.equal(a.fileUrl, `/api/files/download/${a.fileKey}`);
    assert.equal(a.fileSize, 11);
    assert.equal(a.storageProvider, 'MEGA');
    assert.notEqual(a.fileKey, b.fileKey);
    assert.equal(storage.root.children[0].name, 'Orbit');
    assert.equal(storage.root.children[0].children[0].name, 'Other files');
    assert.equal(storage.root.children[0].children[0].children.length, 2);

    const read = await driver.getFileStream(a.fileKey);
    assert.equal(read?.size, 11);
    assert.equal(read?.fileName, 'hello.txt');
    assert.equal(await text(read!.stream as Readable), 'hello world');
  });

  it('reuses existing folders, and uploads an empty file', async () => {
    const { driver, storage, calls } = setup();
    await (await storage.root.mkdir('Orbit')).mkdir('Other files');
    calls.mkdir = 0;
    const empty = await upload(driver, '');
    assert.equal(empty?.fileSize, 0);
    assert.equal(calls.mkdir, 0);
    assert.equal(await text((await driver.getFileStream(empty!.fileKey))!.stream as Readable), '');
  });

  it("puts each channel's files in its own folder; a file still opens after its folder is renamed", async () => {
    const { driver, storage } = setup();
    const inGeneral = await upload(driver, 'g', 'ws1', 'g.txt', 'general');
    await upload(driver, 'r', 'ws1', 'r.txt', 'random');
    await upload(driver, 'p', 'ws1', 'p.png');
    const subfolders = storage.root.children[0].children;
    assert.deepEqual(subfolders.map((f: any) => f.name).sort(), ['#general', '#random', 'Other files']);
    // Found by its handle, never by folder: renaming the folder (as a channel rename would) changes nothing.
    subfolders.find((f: any) => f.name === '#general').name = 'renamed';
    assert.equal(await text((await driver.getFileStream(inGeneral!.fileKey))!.stream as Readable), 'g');
  });

  it('serves byte ranges, including 0-0, which megajs alone would read as "the whole file"', async () => {
    const { driver } = setup();
    const { fileKey } = (await upload(driver, 'abcdefghijklmnopqrstuvwxyz'))!;
    const range = async (start: number, end: number) => text((await driver.getFileStream(fileKey, { start, end }))!.stream as Readable);
    assert.equal(await range(2, 4), 'cde');
    assert.equal(await range(0, 0), 'a');
    assert.equal(await range(25, 25), 'z');
  });

  it('does not download until the stream is read', async () => {
    const { driver, calls } = setup();
    const { fileKey } = (await upload(driver, 'unused'))!;
    const read = await driver.getFileStream(fileKey);
    (read!.stream as Readable).destroy();
    assert.equal(calls.downloads, 0);
  });

  it('an unknown file reloads the tree once (another server may have stored it), then reads as missing', async () => {
    const { driver, log } = setup();
    assert.equal(await driver.getFileStream('mega/ws1/zzzzzzzz'), null);
    assert.equal(log.refreshes, 1);
    assert.equal(await driver.getFileStream('mega/ws1/bad'), null);
    assert.equal(log.refreshes, 1, 'a malformed key never reaches MEGA');
  });

  it('after detaching, MEGA files read as missing (and come back when the account is attached again)', async () => {
    const state: { attached?: boolean } = {};
    const { driver } = setup(state);
    const { fileKey } = (await upload(driver, 'kept'))!;
    state.attached = false;
    assert.equal(await driver.getFileStream(fileKey), null);
    assert.equal(await driver.deleteFile(fileKey), false);
    state.attached = true;
    assert.equal(await text((await driver.getFileStream(fileKey))!.stream as Readable), 'kept');
  });

  it('deletes permanently; deleting again reports false', async () => {
    const { driver, files } = setup();
    const { fileKey } = (await upload(driver, 'bye'))!;
    assert.equal(await driver.deleteFile(fileKey), true);
    assert.equal(Object.keys(files).length, 0);
    assert.equal(await driver.deleteFile(fileKey), false);
  });

  it('retries a failed upload once with a fresh tree (the folder may have been deleted in MEGA)', async () => {
    const { driver, calls, log } = setup();
    calls.failUploads = 1;
    const result = await upload(driver, 'second try');
    assert.ok(result);
    assert.equal(log.refreshes, 1);
    assert.equal(log.notes.length, 1, 'the error is reported, so an ended session shows as "attach again"');
  });

  it('refuses the upload (never silently stores it elsewhere) when MEGA keeps failing, and leaves no temp file', async () => {
    const { driver, calls } = setup();
    calls.failUploads = 2;
    const before = tempFiles();
    await assert.rejects(upload(driver, 'x'), (err) => err instanceof StorageUnavailableError && /try again/.test(err.message));
    assert.equal(tempFiles(), before);
  });

  it('refuses the upload while the attached account\'s sign-in has ended', async () => {
    const { driver } = setup({ status: MEGA_AUTH_EXPIRED });
    await assert.rejects(upload(driver, 'x'), (err) => err instanceof StorageUnavailableError && /attach MEGA again/.test(err.message));
  });

  it('does not send a file cut off at the size limit', async () => {
    const { driver, calls } = setup();
    const stream = Object.assign(Readable.from([Buffer.from('partial')]), { truncated: true });
    await assert.rejects(
      driver.uploadFile({ stream, fileName: 'big.bin', mimeType: 'application/octet-stream', workspaceId: 'ws1' }),
      (err: any) => err.code === 'FST_REQ_FILE_TOO_LARGE',
    );
    assert.equal(calls.mkdir, 0);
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
  it('reads the error code, and treats an ended session or blocked account as "attach again"', () => {
    assert.equal(megaErrorCode(new Error('ESID (-15): Invalid or expired user session, please relogin')), 'ESID');
    assert.equal(megaErrorCode(new Error('socket hang up')), null);
    assert.equal(isMegaSessionError(new Error('EBLOCKED (-16): User blocked')), true);
    assert.equal(isMegaSessionError(new Error('EAGAIN (-3): ...')), false);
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
      const result = describeLoginError(new Error(message), codeGiven);
      assert.equal(result.code, expected, message);
      assert.notEqual(result.status, 401);
    }
  });
});
