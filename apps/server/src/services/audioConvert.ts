import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import { promisify } from 'util';
import { normalizeMimeType } from './fileResponse.js';

const run = promisify(execFile);

/** Chrome/Edge/Firefox record WebM or Ogg, which iOS (AVPlayer) cannot play at all. AAC in MP4 plays everywhere. */
const UNPLAYABLE_ON_IOS = new Set(['audio/webm', 'audio/ogg']);

export interface PreparedAudio {
  stream: NodeJS.ReadableStream;
  fileName: string;
  mimeType: string;
  /** Removes temp files. Call once the stream has been stored. */
  cleanup: () => Promise<void>;
}

/**
 * Converts WebM/Ogg audio to AAC .m4a so iOS can play it. Anything else passes through untouched. If ffmpeg is missing
 * or fails, the original upload is returned as it was: a file that only some clients can play beats a lost upload.
 */
export async function prepareAudioUpload(input: NodeJS.ReadableStream, fileName: string, mimeType: string): Promise<PreparedAudio> {
  if (!UNPLAYABLE_ON_IOS.has(normalizeMimeType(mimeType))) {
    return { stream: input, fileName, mimeType, cleanup: async () => {} };
  }

  // Temp files, not pipes: MP4 written to a pipe can't put its index up front (+faststart), and players want it there.
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orbit-audio-'));
  const cleanup = () => fs.promises.rm(dir, { recursive: true, force: true });
  const src = path.join(dir, 'in');
  const out = path.join(dir, 'out.m4a');
  try {
    await pipeline(input, fs.createWriteStream(src));
  } catch (err) {
    await cleanup();
    throw err;
  }

  try {
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', src, '-vn', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out], {
      timeout: 120_000,
    });
    return { stream: fs.createReadStream(out), fileName: fileName.replace(/\.[^./\\]*$/, '') + '.m4a', mimeType: 'audio/mp4', cleanup };
  } catch (err) {
    console.warn(`[audio] could not convert ${mimeType} to m4a, storing the original:`, (err as Error).message);
    return { stream: fs.createReadStream(src), fileName, mimeType, cleanup };
  }
}
