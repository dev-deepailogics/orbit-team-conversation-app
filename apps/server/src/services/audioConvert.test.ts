// prepareAudioUpload: WebM/Ogg audio becomes .m4a for iOS; anything that can't be converted is kept as uploaded.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { buffer } from 'stream/consumers';
import { prepareAudioUpload } from './audioConvert.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('prepareAudioUpload', () => {
  it('passes other files through untouched', async () => {
    const input = Readable.from([Buffer.from('hello')]);
    const out = await prepareAudioUpload(input, 'clip.m4a', 'audio/mp4');
    assert.equal(out.stream, input);
    assert.equal(out.fileName, 'clip.m4a');
    assert.equal(out.mimeType, 'audio/mp4');
  });

  it('keeps the original when it cannot be converted', async () => {
    const bytes = Buffer.from('not really webm');
    const out = await prepareAudioUpload(Readable.from([bytes]), 'Voice message.webm', 'audio/webm;codecs=opus');
    try {
      assert.equal(out.fileName, 'Voice message.webm');
      assert.equal(out.mimeType, 'audio/webm;codecs=opus');
      assert.deepEqual(await buffer(out.stream), bytes);
    } finally {
      await out.cleanup();
    }
  });

  it('converts WebM/Opus to AAC .m4a', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-audio-test-'));
    const webm = path.join(dir, 'in.webm');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=1', '-c:a', 'libopus', webm]);
    const out = await prepareAudioUpload(fs.createReadStream(webm), 'Voice message 2026-12-22 10-00-00.webm', 'audio/webm');
    try {
      assert.equal(out.fileName, 'Voice message 2026-12-22 10-00-00.m4a');
      assert.equal(out.mimeType, 'audio/mp4');
      const head = await buffer(out.stream);
      assert.equal(head.subarray(4, 8).toString(), 'ftyp', 'an MP4 file');
    } finally {
      await out.cleanup();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
