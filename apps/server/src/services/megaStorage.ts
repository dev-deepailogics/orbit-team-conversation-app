import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { Storage } from 'megajs';
import type { StorageDriver } from './storage.js';
import { getWorkspaceMega, megaErrorCode, noteMegaError, refreshMegaTree, type MegaUnavailable } from './megaAuth.js';

/**
 * MEGA object storage: while a workspace has a MEGA account attached (see routes/mega.ts), everything it uploads is
 * stored in that account's "Orbit" folder.
 *
 * Keys look like "mega/<workspaceId>/<nodeHandle>", so reads and deletes know which account holds a file without a
 * database lookup. Files stored before MEGA was attached (or after it was detached) keep working through their own keys.
 */
export const MEGA_KEY_PREFIX = 'mega/';
const FOLDER_NAME = 'Orbit';
const NODE_HANDLE = /^[A-Za-z0-9_-]{8}$/;

type MegaNode = Storage['root'];
type UploadParams = Parameters<StorageDriver['uploadFile']>[0];

/** The workspace has MEGA attached but it can't be used right now; the upload is refused rather than stored elsewhere. */
export class StorageUnavailableError extends Error {
  readonly code = 'STORAGE_UNAVAILABLE';
}

export const isMegaKey = (fileKey: string) => fileKey.startsWith(MEGA_KEY_PREFIX);

export function parseMegaKey(fileKey: string): { workspaceId: string; handle: string } | null {
  if (!isMegaKey(fileKey)) return null;
  const [workspaceId, handle, ...rest] = fileKey.slice(MEGA_KEY_PREFIX.length).split('/');
  return workspaceId && handle && NODE_HANDLE.test(handle) && rest.length === 0 ? { workspaceId, handle } : null;
}

/** Starts the download only when the stream is first read, so a stream that is never used costs nothing. */
function lazyStream(open: () => Readable): Readable {
  let source: Readable | undefined;
  const out = new Readable({
    read() {
      if (source) {
        source.resume();
        return;
      }
      source = open();
      source.on('data', (chunk) => {
        if (!out.push(chunk)) source!.pause();
      });
      source.on('end', () => out.push(null));
      source.on('error', (err) => out.destroy(err));
    },
    destroy(err, callback) {
      source?.destroy();
      callback(err);
    },
  });
  return out;
}

/** Passes the first n bytes and drops the rest. */
function firstBytes(n: number): Transform {
  let left = n;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (left > 0) {
        const part = chunk.subarray(0, left);
        left -= part.length;
        this.push(part);
      }
      callback();
    },
  });
}

/** The account's "Orbit" folder, created on first use; concurrent uploads share one lookup/creation per file tree. */
const folders = new WeakMap<Storage, Promise<MegaNode>>();
function orbitFolder(storage: Storage): Promise<MegaNode> {
  let folder = folders.get(storage);
  if (!folder) {
    const existing = storage.root.children?.find((c) => c.directory && c.name === FOLDER_NAME);
    folder = existing ? Promise.resolve(existing) : storage.root.mkdir(FOLDER_NAME);
    folder.catch(() => folders.delete(storage));
    folders.set(storage, folder);
  }
  return folder;
}

function putFile(folder: MegaNode, file: string, size: number, name: string): Promise<MegaNode> {
  return new Promise<MegaNode>((resolve, reject) => {
    // MEGA needs the size up front; an empty file is passed as an empty buffer (MEGA ends the upload at once).
    const file$ = size > 0 ? fs.createReadStream(file) : null;
    // If MEGA fails before reading it, the file stream must not be left open, or throw an error nobody listens to.
    file$?.on('error', reject);
    const upload = folder.upload({ name, size }, (file$ ?? Buffer.alloc(0)) as any) as unknown as NodeJS.WritableStream & {
      complete: Promise<MegaNode>;
    };
    upload.on('error', reject);
    upload.complete.then(resolve, reject).finally(() => file$?.destroy());
  });
}

const unavailable = (mega: MegaUnavailable) => new StorageUnavailableError(`Uploads in this workspace are stored in MEGA, but ${mega.error.charAt(0).toLowerCase()}${mega.error.slice(1)}`);

/** Where the driver finds a workspace's signed-in MEGA account (replaceable in tests). */
export type MegaAccounts = {
  get: typeof getWorkspaceMega;
  refresh: typeof refreshMegaTree;
  noteError: typeof noteMegaError;
};
const ACCOUNTS: MegaAccounts = { get: getWorkspaceMega, refresh: refreshMegaTree, noteError: noteMegaError };

export class MegaStorageDriver {
  public providerName = 'MEGA';

  constructor(private accounts: MegaAccounts = ACCOUNTS) {}

  /**
   * Stores the file in the workspace's MEGA account, or returns null when the workspace has no MEGA attached (the caller
   * then stores it on the server). Throws StorageUnavailableError when MEGA is attached but can't be used.
   */
  async uploadFile({ stream, fileName, workspaceId }: UploadParams) {
    const first = await this.accounts.get(workspaceId);
    if ('error' in first && first.code === 'MEGA_NOT_CONNECTED') return null;

    // The incoming stream has no size, so it is written to a private temp file first. This also allows one retry.
    const tmp = path.join(os.tmpdir(), `orbit-mega-${randomBytes(12).toString('hex')}`);
    try {
      await pipeline(stream, fs.createWriteStream(tmp, { mode: 0o600 }));
      // A file cut off at the upload size limit is rejected by the caller anyway: don't send it to MEGA first.
      if ((stream as { truncated?: boolean }).truncated) {
        throw Object.assign(new Error('File exceeds the size limit'), { code: 'FST_REQ_FILE_TOO_LARGE' });
      }
      if ('error' in first) throw unavailable(first);
      const { size } = await fs.promises.stat(tmp);

      let node: MegaNode;
      try {
        node = await putFile(await orbitFolder(first.storage), tmp, size, fileName);
      } catch (err) {
        this.accounts.noteError(workspaceId, err);
        // The folder may have been deleted on MEGA's website: load the tree again and retry once.
        await this.accounts.refresh(workspaceId, { olderThanMs: 0 });
        const again = await this.accounts.get(workspaceId);
        if ('error' in again) throw unavailable(again);
        node = await putFile(await orbitFolder(again.storage), tmp, size, fileName);
      }

      const fileKey = `${MEGA_KEY_PREFIX}${workspaceId}/${node.nodeId}`;
      return { fileKey, fileUrl: `/api/files/download/${fileKey}`, fileSize: size, storageProvider: this.providerName };
    } catch (err) {
      if (err instanceof StorageUnavailableError || (err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw err;
      console.error('MEGA upload failed:', (err as Error)?.message);
      const code = megaErrorCode(err);
      throw new StorageUnavailableError(
        code === 'EOVERQUOTA'
          ? "This workspace's MEGA storage is full. Free up space in MEGA or ask an admin to attach another account."
          : 'Could not store the file in MEGA. Please try again.',
      );
    } finally {
      await fs.promises.unlink(tmp).catch(() => {});
    }
  }

  /** The file's node. If this server doesn't know it yet (stored by another Orbit server), reload the tree once. */
  private async findFile(fileKey: string): Promise<MegaNode | null> {
    const key = parseMegaKey(fileKey);
    if (!key) return null;
    const find = async () => {
      const mega = await this.accounts.get(key.workspaceId);
      if ('error' in mega) return undefined; // detached or unreachable: the file can't be read for now
      const node = mega.storage.files[key.handle];
      return node && !node.directory ? node : null;
    };
    const node = await find();
    if (node !== null) return node ?? null;
    await this.accounts.refresh(key.workspaceId);
    return (await find()) ?? null;
  }

  async getFileStream(fileKey: string, options?: { start?: number; end?: number }) {
    const node = await this.findFile(fileKey).catch((err) => {
      console.error(`Could not reach MEGA for ${fileKey}:`, (err as Error)?.message);
      return null;
    });
    if (!node) return null;

    const size = node.size ?? 0;
    const start = options?.start ?? 0;
    const end = options?.end;
    const open = (): Readable => {
      if (!options || size === 0) return node.download({});
      // megajs reads end = 0 as "to the end", so the one-byte range 0-0 fetches one AES block and trims it.
      if (end === 0) return size === 1 ? node.download({}) : node.download({ start: 0, end: Math.min(15, size - 1) }).pipe(firstBytes(1));
      return node.download({ start, end });
    };
    const out = lazyStream(open);
    out.on('error', (err) => {
      this.accounts.noteError(parseMegaKey(fileKey)!.workspaceId, err);
      console.error(`Failed to read MEGA file ${fileKey}:`, err?.message);
    });
    return { stream: out, size, fileName: node.name || undefined };
  }

  async deleteFile(fileKey: string): Promise<boolean> {
    try {
      const node = await this.findFile(fileKey);
      if (!node) return false;
      await node.delete(true); // permanent: a deleted file shouldn't linger in MEGA's Rubbish Bin
      return true;
    } catch (err) {
      this.accounts.noteError(parseMegaKey(fileKey)!.workspaceId, err);
      console.error(`Failed to delete MEGA file ${fileKey}:`, (err as Error)?.message);
      return false;
    }
  }
}
